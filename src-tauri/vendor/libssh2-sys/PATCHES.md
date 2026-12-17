# libssh2-sys local patch

Source: crates.io libssh2-sys 0.3.4.
Original crate SHA-256: fce5a0b125f6aeac93b304b35f7f1e9f054aad29ddac57091928e41df3ccd233.
The Rust binding/build files and the bundled libssh2 source/include files,
pkg-config template, and license notices are retained. Unused upstream docs,
examples, and build systems are omitted.

Changes:
- libssh2/src/agent.c: set agent->fd to LIBSSH2_INVALID_SOCKET immediately after
  closing it on Unix connect failure. Otherwise Agent::drop can close a descriptor
  that another thread has reused, corrupting unrelated sockets or files.
- libssh2/include/libssh2.h and libssh2/src/session.c: expose the SSH receive
  sequence number for terminal liveness checks.
- libssh2/src/sftp.c: use the advertised OpenSSH POSIX rename extension to
  honor atomic overwrite requests on SFTP v3.
- lib.rs: bind the receive sequence and external public-key signer APIs.
- build.rs: always build the bundled sources, which include these changes.

Regression: agent_transport::tests::failed_agent_connect_does_not_close_reused_descriptor.
The separate EOF receive-loop workaround remains in the app.
