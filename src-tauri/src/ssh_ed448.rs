//! RFC 8709 user authentication through libssh2's external signer.
use openssl::{
    pkey::{Id, PKey, Private},
    sign::Signer,
};
use std::{
    ffi::{c_void, CString},
    fs::OpenOptions,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::Path,
};
use zeroize::Zeroizing;

const KEY_TYPE: &[u8] = b"ssh-ed448";
const MAX_PEM_BYTES: u64 = 128 * 1024;
const SIGNATURE_BYTES: usize = 114;

pub(crate) fn load(path: &Path, passphrase: Option<&str>) -> Option<PKey<Private>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_PEM_BYTES {
        return None;
    }
    let mut bytes = Zeroizing::new(Vec::new());
    file.take(MAX_PEM_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_PEM_BYTES {
        return None;
    }
    let key = if bytes.starts_with(b"-----BEGIN ENCRYPTED PRIVATE KEY-----") {
        PKey::private_key_from_pem_passphrase(&bytes, passphrase?.as_bytes()).ok()
    } else if bytes.starts_with(b"-----BEGIN PRIVATE KEY-----") {
        PKey::private_key_from_pem(&bytes).ok()
    } else {
        None
    }?;
    (key.id() == Id::ED448).then_some(key)
}

fn ssh_string(output: &mut Vec<u8>, value: &[u8]) {
    output.extend_from_slice(&(value.len() as u32).to_be_bytes());
    output.extend_from_slice(value);
}

fn public_key(key: &PKey<Private>) -> Result<Vec<u8>, String> {
    let public = key.raw_public_key().map_err(|error| error.to_string())?;
    let mut blob = Vec::new();
    ssh_string(&mut blob, KEY_TYPE);
    ssh_string(&mut blob, &public);
    Ok(blob)
}

pub(crate) fn fingerprint(key: &PKey<Private>) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
    use sha2::{Digest, Sha256};
    Ok(format!(
        "SHA256:{} (ED448)",
        STANDARD_NO_PAD.encode(Sha256::digest(public_key(key)?))
    ))
}

fn sign(key: &PKey<Private>, input: &[u8]) -> Result<Vec<u8>, openssl::error::ErrorStack> {
    Signer::new_without_digest(key)?.sign_oneshot_to_vec(input)
}

unsafe extern "C" fn sign_callback(
    _session: *mut libssh2_sys::LIBSSH2_SESSION,
    signature: *mut *mut u8,
    signature_len: *mut usize,
    input: *const u8,
    input_len: usize,
    context: *mut *mut c_void,
) -> libc::c_int {
    if signature.is_null() || signature_len.is_null() || input.is_null() || context.is_null() {
        return -1;
    }
    // libssh2 calls this synchronously with the live key and a readable signing buffer.
    let Some(key) = (unsafe { (*context).cast::<PKey<Private>>().as_ref() }) else {
        return -1;
    };
    let input = unsafe { std::slice::from_raw_parts(input, input_len) };
    let Ok(bytes) = sign(key, input) else {
        return -1;
    };
    if bytes.len() != SIGNATURE_BYTES {
        return -1;
    }
    // ssh2::Session::new uses libssh2's default malloc/free allocator.
    let result = unsafe { libc::malloc(bytes.len()).cast::<u8>() };
    if result.is_null() {
        return -1;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), result, bytes.len());
        *signature = result;
        *signature_len = bytes.len();
    }
    0
}

pub(crate) fn authenticate(
    session: &ssh2::Session,
    username: &str,
    key: &PKey<Private>,
) -> Result<(), String> {
    let username = CString::new(username).map_err(|_| "Invalid SSH username")?;
    let public = public_key(key)?;
    let mut context = std::ptr::from_ref(key).cast_mut().cast::<c_void>();
    let mut raw = session.raw();
    // The session lock and the signing key outlive the synchronous libssh2 call.
    let result = unsafe {
        libssh2_sys::libssh2_userauth_publickey(
            &mut *raw,
            username.as_ptr(),
            public.as_ptr(),
            public.len(),
            sign_callback,
            &mut context,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(ssh2::Error::from_session_error_raw(&mut *raw, result).to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::sign::Verifier;

    #[test]
    fn public_blob_and_signature_use_rfc_8709_lengths() {
        let key = PKey::generate_ed448().unwrap();
        let blob = public_key(&key).unwrap();
        assert_eq!(&blob[..4], &9_u32.to_be_bytes());
        assert_eq!(&blob[4..13], KEY_TYPE);
        assert_eq!(&blob[13..17], &57_u32.to_be_bytes());
        assert_eq!(blob.len(), 74);
        let content = b"SSH user authentication fixture";
        let signature = sign(&key, content).unwrap();
        assert_eq!(signature.len(), SIGNATURE_BYTES);
        let mut verifier = Verifier::new_without_digest(&key).unwrap();
        assert!(verifier.verify_oneshot(&signature, content).unwrap());
        assert!(!verifier
            .verify_oneshot(&signature, b"Different challenge")
            .unwrap());
    }

    #[test]
    #[ignore = "requires the disposable SSH fixture virtualenv"]
    fn managed_ssh_authenticates_with_an_ed448_key() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let fixture = crate::ssh_test_fixture::SshFixture::start("publickey-ed448");
        let key = PKey::generate_ed448().unwrap();
        let path = fixture.directory.join("ed448.pem");
        std::fs::write(&path, key.private_key_to_pem_pkcs8().unwrap()).unwrap();
        std::fs::write(
            fixture.directory.join("client.pub"),
            format!("ssh-ed448 {}", STANDARD.encode(public_key(&key).unwrap())),
        )
        .unwrap();
        let socket = std::net::TcpStream::connect(("127.0.0.1", fixture.port)).unwrap();
        let mut session = ssh2::Session::new().unwrap();
        session.set_tcp_stream(socket);
        session.set_timeout(3_000);
        session.handshake().unwrap();
        let trust = std::fs::read_to_string(fixture.directory.join("known_hosts")).unwrap();
        let host_key = STANDARD
            .decode(trust.split_whitespace().nth(2).unwrap())
            .unwrap();
        assert_eq!(session.host_key().unwrap().0, host_key);
        authenticate(&session, "qa", &load(&path, None).unwrap()).unwrap();
        assert!(session.authenticated());
    }
}
