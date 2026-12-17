//! RDP TLS and CredSSP connector adapted from ZestSSH (26229b1).
#![allow(dead_code)]

use std::sync::{Arc, Mutex};

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName as TlsServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use tokio::io::{AsyncRead, AsyncWrite};

use ironrdp_connector::credssp::{CredsspAuth, CredsspSequence};
use ironrdp_connector::sspi::credssp::TsRequest;
use ironrdp_connector::sspi::generator::{GeneratorState, NetworkRequest};
use ironrdp_connector::{
    custom_err, general_err, reason_err, AudioPlaybackMode, BitmapConfig, ClientConnector,
    ClientConnectorState, Config, ConnectionResult, ConnectorError, ConnectorErrorKind,
    ConnectorResult, Credentials, DesktopSize, ServerName,
};
use ironrdp_pdu::gcc::{ConnectionType, KeyboardType, RdpVersion};
use ironrdp_pdu::rdp::capability_sets::{
    client_codecs_capabilities, BitmapCodecs, MajorPlatformType, RailSupportLevel,
};
use ironrdp_pdu::rdp::client_info::{PerformanceFlags, TimezoneInfo};
use ironrdp_pdu::WriteBuf;
use ironrdp_tokio::{FramedWrite as _, NetworkClient, ShouldUpgrade, TokioFramed};
use sha2::{Digest as _, Sha256};

/// Kerberos would ask the KDC through this; sessions do NTLM only for now.
pub struct NoNetwork;

impl NetworkClient for NoNetwork {
    async fn send(&mut self, _request: &NetworkRequest) -> ConnectorResult<Vec<u8>> {
        Err(general_err!("no KDC is reached (NTLM only)"))
    }
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256(der: &[u8]) -> [u8; 32] {
    Sha256::digest(der).into()
}

/// The certificate check: the pinned fingerprint (or, for the probe's first use, any). What was
/// shown is kept for the error.
#[derive(Debug)]
struct PinVerifier {
    pin: Option<[u8; 32]>,
    accept_unpinned: bool,
    shown: Arc<Mutex<Option<(Vec<u8>, bool)>>>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &TlsServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let trusted = match self.pin {
            Some(pin) => pin == sha256(end_entity.as_ref()),
            None => self.accept_unpinned,
        };
        *self.shown.lock().unwrap() = Some((end_entity.as_ref().to_vec(), trusted));
        if trusted {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General("certificate not pinned".into()))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// What TLS settled on.
#[derive(Debug, Clone)]
pub struct TlsFacts {
    pub protocol: String,
    pub cipher_suite: String,
    pub cert_sha256: [u8; 32],
    /// The certificate's subject public key (CredSSP binds to it).
    pub public_key: Vec<u8>,
    /// It matched the pin (false: nothing was pinned and the probe took it as first seen).
    pub pinned: bool,
}

/// Why TLS did not come up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TlsFailure {
    /// The certificate is not the pinned one (or nothing was pinned): its SHA-256 and the
    /// certificate itself (DER), for the question the app asks.
    Untrusted { sha256: [u8; 32], der: Vec<u8> },
    /// The handshake failed otherwise.
    Failed(String),
}

impl std::fmt::Display for TlsFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TlsFailure::Untrusted { sha256, .. } => {
                write!(f, "certificate not trusted: SHA-256 {}", hex(sha256))
            }
            TlsFailure::Failed(e) => write!(f, "TLS: {e}"),
        }
    }
}

/// The user name and the password, kept out of the connector until TLS is up.
///
/// IronRDP writes the user name into the connection request (`Cookie: mstshash=<name>`, which a
/// load balancer may read), and that request is the one message that crosses before TLS: on a
/// direct connection anyone on the path would read the account's name, and so would a server
/// that has not shown its certificate yet. A connector whose user name is empty sends no cookie,
/// so [hold_credentials] takes both out of the settings, and [Secured::sign_in] puts them back,
/// inside TLS. The sign-in asks for this value and only [hold_credentials] makes one, so a
/// session cannot be written that leaves the step out. (Found by the test
/// `a_server_that_picks_rdp_without_tls_is_refused_and_told_nothing`.)
///
/// It also knows whether the password would go outside CredSSP (the settings ask for no
/// CredSSP and there is a password: [Nla::HostSecret]). Such a password is for one server alone,
/// the one whose certificate was pinned, so [Secured::sign_in] sends it nowhere else.
///
/// While it is held here the password is this crate's copy, and it is wiped when this goes
/// without having been given to the connector (TLS failed, the certificate was not the trusted
/// one, the guard said no). Once given, the copy is IronRDP's, which keeps it as a plain String
/// (as sspi keeps the ones CredSSP makes).
pub struct HeldCredentials {
    credentials: Credentials,
    only_to_the_pinned: bool,
}

impl HeldCredentials {
    /// The credentials, taken out: what is left holds no password.
    fn take(&mut self) -> Credentials {
        let nobody = Credentials::UsernamePassword {
            username: String::new(),
            password: String::new(),
        };
        std::mem::replace(&mut self.credentials, nobody)
    }
}

impl Drop for HeldCredentials {
    fn drop(&mut self) {
        use zeroize::Zeroize as _;
        if let Credentials::UsernamePassword { password, .. } = &mut self.credentials {
            // The whole buffer, its spare capacity too.
            password.zeroize();
        }
    }
}

/// Takes the credentials out of `config`, for [Secured::sign_in] to put back.
pub fn hold_credentials(config: &mut Config) -> HeldCredentials {
    let nobody = Credentials::UsernamePassword {
        username: String::new(),
        password: String::new(),
    };
    let credentials = std::mem::replace(&mut config.credentials, nobody);
    let has_password = match &credentials {
        Credentials::UsernamePassword { password, .. } => !password.is_empty(),
        _ => true,
    };
    HeldCredentials {
        credentials,
        only_to_the_pinned: !config.enable_credssp && has_password,
    }
}

impl HeldCredentials {
    /// Whether these may be given to the server TLS came up with (`facts`). A password that
    /// CredSSP does not carry (the ZestSSH Host's one-time secret) is sent only where the
    /// certificate was the very one that was pinned: with no pin, or with any certificate
    /// taken (the probe's first use), nothing of it leaves.
    fn may_go_to(&self, facts: &TlsFacts) -> ConnectorResult<()> {
        if self.only_to_the_pinned && !facts.pinned {
            return Err(general_err!(
                "a password outside NLA goes only to a pinned certificate"
            ));
        }
        Ok(())
    }
}

fn give_back(connector: &mut ClientConnector, mut held: HeldCredentials) {
    connector.config.credentials = held.take();
}

/// A stream TLS has come up on, with what TLS settled.
///
/// Its fields are private and [tls_upgrade] is the only thing that fills them, so holding one
/// is the proof that the handshake ran and the certificate was the pinned one. The sign-in
/// takes this and nothing else ([Secured::sign_in]).
pub struct Secured<T> {
    framed: TokioFramed<T>,
    facts: TlsFacts,
}

/// Signed in: the connector's result and the stream the session goes on with, the one TLS came
/// up on. Made only by [Secured::sign_in] (the last field is private).
pub struct SignedIn<T> {
    pub connection: ConnectionResult,
    pub framed: TokioFramed<T>,
    pub facts: TlsFacts,
    /// The server asked for NLA, and CredSSP ran before anything else was sent.
    pub nla: bool,
    _only_from_sign_in: (),
}

impl<T> Secured<T>
where
    T: AsyncRead + AsyncWrite + Send + Sync + Unpin,
{
    /// The rest of the connection sequence, inside TLS: the credentials go back into the
    /// connector, then CredSSP when the server asked for NLA (bound to the certificate's public
    /// key), the settings, the channels, the licence and the capabilities. A server that
    /// redirects to another session is not followed.
    pub async fn sign_in(
        self,
        should_upgrade: ShouldUpgrade,
        mut connector: ClientConnector,
        credentials: HeldCredentials,
        server_name: &str,
    ) -> ConnectorResult<SignedIn<T>> {
        let Secured { mut framed, facts } = self;
        credentials.may_go_to(&facts)?;
        give_back(&mut connector, credentials);
        let upgraded = ironrdp_tokio::mark_as_upgraded(should_upgrade, &mut connector);
        let nla = connector.should_perform_credssp();
        if nla {
            // Ours, so that IronRDP's own (inside the call below) finds it done.
            credssp(&mut connector, &mut framed, server_name, &facts.public_key).await?;
        }
        let outcome = ironrdp_tokio::connect_finalize(
            upgraded,
            connector,
            &mut framed,
            &mut NoNetwork,
            ServerName::new(server_name),
            facts.public_key.clone(),
            None,
        )
        .await?;
        let connection = outcome.into_connected()?;
        Ok(SignedIn {
            connection,
            framed,
            facts,
            nla,
            _only_from_sign_in: (),
        })
    }
}

/// The size of an NTLM signature, which sspi takes off the front of the server's proof.
const CREDSSP_SIGNATURE: usize = 16;

/// A CredSSP message of the server's, looked at before sspi gets it.
///
/// sspi 0.23.0 and 0.23.1 split the server's proof of the TLS key (`pubKeyAuth`) at 16 bytes
/// without looking at its length (src/credssp/mod.rs, `decrypt_message`), so a shorter proof
/// panicked: any server a person connects to could end the app with one message, after its
/// certificate was accepted and before it had signed anyone in. Found by fuzzing the sign-in
/// (fuzz/fuzz_targets/rdp_credssp.rs) within three minutes.
fn fit_for_sspi(message: &TsRequest) -> ConnectorResult<()> {
    match &message.pub_key_auth {
        Some(proof) if proof.len() < CREDSSP_SIGNATURE => Err(reason_err!(
            "CredSSP",
            "the server's proof of the TLS key is {} bytes, shorter than a signature",
            proof.len()
        )),
        _ => Ok(()),
    }
}

/// CredSSP (NLA), inside TLS: NTLM, bound to the certificate's public key. The steps are those of
/// IronRDP's own loop (ironrdp-async 0.12.0, `perform_credssp`, which this stands in for), with
/// one thing added: each message of the server's passes [fit_for_sspi] first.
async fn credssp<T>(
    connector: &mut ClientConnector,
    framed: &mut TokioFramed<T>,
    server_name: &str,
    public_key: &[u8],
) -> ConnectorResult<()>
where
    T: AsyncRead + AsyncWrite + Send + Sync + Unpin,
{
    let ClientConnectorState::Credssp {
        selected_protocol, ..
    } = connector.state
    else {
        return Err(general_err!("the connector is not at CredSSP"));
    };
    let (mut sequence, mut message) = CredsspSequence::init(
        connector.config.credentials.clone(),
        connector.config.domain.as_deref(),
        selected_protocol,
        ServerName::new(server_name),
        public_key.to_vec(),
        CredsspAuth::Ntlm,
    )?;
    let mut buf = WriteBuf::new();
    loop {
        let ours = {
            let mut generator = sequence.process_ts_request(message);
            let mut state = generator.start();
            loop {
                match state {
                    // Kerberos would ask its KDC here; [NoNetwork] refuses.
                    GeneratorState::Suspended(request) => {
                        let answer = NoNetwork.send(&request).await?;
                        state = generator.resume(Ok(answer));
                    }
                    GeneratorState::Completed(done) => {
                        break done.map_err(|e| {
                            ConnectorError::new("CredSSP", ConnectorErrorKind::Credssp(e))
                        })?;
                    }
                }
            }
        };
        buf.clear();
        let written = sequence.handle_process_result(ours, &mut buf)?;
        if let Some(len) = written.size() {
            framed
                .write_all(&buf[..len])
                .await
                .map_err(|e| custom_err!("write all", e))?;
        }
        let Some(hint) = sequence.next_pdu_hint() else {
            break;
        };
        let pdu = framed
            .read_by_hint(hint)
            .await
            .map_err(|e| custom_err!("read frame by hint", e))?;
        match sequence.decode_server_message(&pdu)? {
            Some(next) => {
                fit_for_sspi(&next)?;
                message = next;
            }
            None => break,
        }
    }
    connector.mark_credssp_as_done();
    Ok(())
}

/// TLS over [stream], the certificate trusted only by [pin] (or any, with [accept_unpinned], for
/// the probe's first use). Signatures are verified with ring's algorithms; no key log, no
/// resumption (each connection is new).
pub async fn tls_upgrade<S>(
    stream: S,
    server_name: &str,
    pin: Option<[u8; 32]>,
    accept_unpinned: bool,
) -> Result<Secured<tokio_rustls::client::TlsStream<S>>, TlsFailure>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let shown = Arc::new(Mutex::new(None));
    let verifier = PinVerifier {
        pin,
        accept_unpinned,
        shown: shown.clone(),
        provider: provider.clone(),
    };
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| TlsFailure::Failed(e.to_string()))?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    config.resumption = rustls::client::Resumption::disabled();
    let name = TlsServerName::try_from(server_name.to_owned())
        .unwrap_or_else(|_| TlsServerName::try_from("rdp.invalid").unwrap());
    let tls = match tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(name, stream)
        .await
    {
        Ok(tls) => tls,
        Err(e) => {
            if let Some((der, false)) = shown.lock().unwrap().take() {
                return Err(TlsFailure::Untrusted {
                    sha256: sha256(&der),
                    der,
                });
            }
            return Err(TlsFailure::Failed(e.to_string()));
        }
    };
    let (_, conn) = tls.get_ref();
    let der = conn
        .peer_certificates()
        .and_then(|c| c.first())
        .ok_or_else(|| TlsFailure::Failed("no certificate".into()))?;
    let public_key = {
        use x509_cert::der::Decode as _;
        let cert = x509_cert::Certificate::from_der(der.as_ref())
            .map_err(|e| TlsFailure::Failed(format!("certificate: {e}")))?;
        cert.tbs_certificate()
            .subject_public_key_info()
            .subject_public_key
            .as_bytes()
            .ok_or_else(|| TlsFailure::Failed("the certificate has no public key".into()))?
            .to_vec()
    };
    let cert_sha256 = sha256(der.as_ref());
    let facts = TlsFacts {
        protocol: conn
            .protocol_version()
            .map(|v| format!("{v:?}"))
            .unwrap_or_default(),
        cipher_suite: conn
            .negotiated_cipher_suite()
            .map(|c| format!("{:?}", c.suite()))
            .unwrap_or_default(),
        cert_sha256,
        public_key,
        pinned: pin == Some(cert_sha256),
    };
    Ok(Secured {
        framed: TokioFramed::new(tls),
        facts,
    })
}

/// What the client offers for the picture. The server picks: a server with the graphics pipeline
/// (MS-RDPEGFX) on the dynamic channel uses it when it is offered; one without it but with
/// RemoteFX uses RemoteFX in fast-path surface commands; any other sends bitmap updates (planar
/// or interleaved RLE, or uncompressed).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Graphics {
    /// Bitmap updates only (day 3: no codec offered).
    Bitmap,
    /// RemoteFX in surface commands (the Bitmap Codecs capability set), no graphics pipeline.
    RemoteFx,
    /// The graphics pipeline (its RemoteFX Progressive, RemoteFX, planar, ClearCodec and the
    /// rest; AVC only with an H.264 decoder), and RemoteFX in surface commands for a server
    /// without it. The default.
    Gfx,
}

/// How a session signs in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Nla {
    /// Network Level Authentication or nothing (a host's default): only CredSSP is asked for,
    /// so the name and the password go to a server only inside CredSSP, which proves both
    /// sides know the password and binds the sign-in to the TLS certificate. A server without
    /// NLA is refused, never fallen back to.
    Required,
    /// The host's "Sign in without NLA": TLS alone is asked for, and the app sends no password
    /// at all (the server shows its own sign-in screen, and the person types into the picture).
    Without,
    /// Whatever the server picks, the password in the Client Info PDU where it picks TLS alone:
    /// the developer probe's way, for measuring against any test server. Never a session's.
    Offered,
    /// The ZestSSH Host's own screen server (5.0, the Host's version B): TLS alone is asked
    /// for, and the password goes in the Client Info PDU, inside that TLS. It is the Host's
    /// one-time secret, which the app read through SSH from the same administrators-only file
    /// as the certificate's fingerprint: the certificate must be the pinned one before anything
    /// of it is sent ([Secured::sign_in] refuses otherwise), so no server but the one that
    /// wrote the file is told it, and a secret is good for one sign-in. Never for a server the
    /// person named: there a password outside CredSSP proves nothing about who receives it.
    HostSecret,
}

/// IronRDP's settings for a session: TLS always (never Standard RDP Security), NLA as `nla`
/// says, a US keyboard, no audio, the graphics `graphics` says. The screen session uses it too.
pub fn connector_config(
    width: u16,
    height: u16,
    username: String,
    password: String,
    domain: Option<String>,
    graphics: Graphics,
    nla: Nla,
) -> Config {
    // Without NLA the password is not the app's to send: it would reach a server that has
    // proved nothing but its certificate. The copy given here is wiped, not only let go.
    let password = if nla == Nla::Without {
        drop(zeroize::Zeroizing::new(password));
        String::new()
    } else {
        password
    };
    // RemoteFX (IronRDP's only surface command codec without its qoi features) at 32 bits a
    // pixel; lossless bitmap compression otherwise (no colour subsampling asked for).
    let bitmap = match graphics {
        Graphics::Bitmap => None,
        Graphics::RemoteFx | Graphics::Gfx => Some(BitmapConfig {
            lossy_compression: false,
            color_depth: 32,
            codecs: client_codecs_capabilities(&[]).unwrap_or(BitmapCodecs(Vec::new())),
            drawing_orders: false,
        }),
    };
    Config {
        desktop_size: DesktopSize { width, height },
        monitor_layout: None,
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_extended_layout: None,
        relative_mouse_input: false,
        rdp_version: RdpVersion::V5_PLUS,
        // What the connection request asks for ([Nla]); never Standard RDP Security. Either
        // way the connection is inside TLS: CredSSP runs on top of it.
        enable_tls: nla != Nla::Required,
        enable_credssp: matches!(nla, Nla::Required | Nla::Offered),
        enable_standard_rdp_security: false,
        credentials: Credentials::UsernamePassword { username, password },
        domain,
        client_build: 0,
        client_name: "Ternway".to_owned(),
        keyboard_type: KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        keyboard_functional_keys_count: 12,
        keyboard_layout: 0x0409,
        connection_type: ConnectionType::Lan,
        ime_file_name: String::new(),
        bitmap,
        dig_product_id: String::new(),
        client_dir: "C:\\Windows\\System32\\mstscax.dll".to_owned(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
        platform: platform(),
        hardware_id: None,
        request_data: None,
        // The password in the Client Info PDU, inside TLS: after NLA (Windows signs the person
        // in with what CredSSP already checked), or for the probe; never without NLA. (The
        // ZestSSH Host reads its one-time secret from that PDU without the flag, which asks a
        // Windows server to sign a person in.)
        autologon: matches!(nla, Nla::Required | Nla::Offered),
        #[allow(deprecated, reason = "IronRDP still requires this field in struct literals")]
        enable_audio_playback: false,
        audio_playback_mode: Some(AudioPlaybackMode::Disabled),
        enable_audio_capture: false,
        performance_flags: PerformanceFlags::default(),
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        compression_type: None,
        // The server's pointer shapes come as they are (not drawn into IronRDP's picture, which
        // a session with the graphics pipeline does not show): the app draws them, as VNC's.
        enable_server_pointer: true,
        pointer_software_rendering: false,
        multitransport_flags: None,
        // The early capability flag that tells the server the client takes the graphics
        // pipeline (xrdp then opens it once the dynamic channels are up).
        support_dyn_vc_gfx_protocol: graphics == Graphics::Gfx,
    }
}

pub fn platform() -> MajorPlatformType {
    if cfg!(windows) {
        MajorPlatformType::WINDOWS
    } else if cfg!(target_os = "ios") {
        MajorPlatformType::IOS
    } else if cfg!(target_os = "macos") {
        MajorPlatformType::MACINTOSH
    } else if cfg!(target_os = "android") {
        MajorPlatformType::ANDROID
    } else {
        MajorPlatformType::UNIX
    }
}
