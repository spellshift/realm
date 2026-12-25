use assert_cmd::cargo_bin; // Find our binary
use assert_cmd::prelude::*; // Add methods on commands
use predicates::prelude::*; // Used for writing assertions
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Command; // Run programs
use std::str;
use std::thread;

const GOLEM_CLI_TEST_DIR: &str = "../../bin/golem_cli_test";

// Serves `body` over plain HTTP on an ephemeral loopback port and returns the URL.
// The thread runs until the test process exits; every connection gets one response.
fn spawn_local_http_server(body: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("failed to bind loopback");
    let addr = listener.local_addr().expect("failed to get local addr");

    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = match stream {
                Ok(stream) => stream,
                Err(_) => continue,
            };
            // Drain the request head so the client can read our response.
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
        }
    });

    format!("http://{addr}/readme.md")
}
// Test running `./golem ./nonexistentdir/run.tome`
#[test]
fn test_golem_main_file_not_found() -> anyhow::Result<()> {
    let mut cmd = Command::new(cargo_bin!("golem"));
    cmd.arg("nonexistentdir/run.eldritch");
    cmd.assert()
        .failure()
        .stderr(predicate::str::contains("Error: No such file or asset"));

    Ok(())
}
// Test running `./golem ../../bin/golem_cli_test/syntax_fail.tome`
#[test]
fn test_golem_main_syntax_fail() -> anyhow::Result<()> {
    let mut cmd = Command::new(cargo_bin!("golem"));

    cmd.arg(format!(
        "{GOLEM_CLI_TEST_DIR}_shadow/syntax_fail/main.eldritch"
    ));
    cmd.assert()
        .failure()
        .stderr(predicate::str::contains(r#"SyntaxError"#.to_string()));

    Ok(())
}
// Test running `./golem ../../bin/golem_cli_test/valid_tome/main.eldritch`
#[test]
fn test_golem_main_basic_non_interactive() -> anyhow::Result<()> {
    let mut cmd = Command::new(cargo_bin!("golem"));

    cmd.arg(format!("{GOLEM_CLI_TEST_DIR}/valid_tome/main.eldritch"));
    cmd.assert()
        .success()
        .stdout(predicate::str::contains(r#"HELLO"#))
        .stdout(predicate::str::contains(r#""append", "chmod", "compress""#));

    Ok(())
}

// Test running `./golem ../../bin/golem_cli_test/download_test/main.eldritch`
// Serves the readme from a local HTTP server via GOLEM_TEST_HTTP_URL so the
// test does not depend on internet access to raw.githubusercontent.com.
#[test]
fn test_golem_main_basic_async() -> anyhow::Result<()> {
    let url = spawn_local_http_server("# Realm\nmock readme served by the golem test\n");

    let mut cmd = Command::new(cargo_bin!("golem"));

    cmd.arg(format!("{GOLEM_CLI_TEST_DIR}/download_test/main.eldritch"));
    cmd.env("GOLEM_TEST_HTTP_URL", &url);
    cmd.assert()
        .success()
        .stdout(predicate::str::contains(r#"OKAY!"#));
    Ok(())
}

// Test running `./golem -a ../../bin/golem_cli_test/`
#[test]
fn test_golem_main_loaded_files() -> anyhow::Result<()> {
    let mut cmd = Command::new(cargo_bin!("golem"));
    cmd.arg("-a");
    cmd.arg(GOLEM_CLI_TEST_DIR);
    cmd.assert().success().stdout(predicate::str::contains(
        r#"["append", "chmod", "compress""#,
    ));
    Ok(())
}

// Test running `./golem -a ../../bin/golem_cli_test/ -e`
// NOTE: Depending on how this test is run, the commands may not actually be run
// therefor we only test the output of eldritch and not the stdlib
#[test]
fn test_golem_main_loaded_and_embdedded_files() -> anyhow::Result<()> {
    let mut cmd = Command::new(cargo_bin!("golem"));
    cmd.arg("-e");
    cmd.arg("-a");
    cmd.arg(GOLEM_CLI_TEST_DIR);
    cmd.assert()
        .success()
        .stdout(predicate::str::contains(
            r#"hello from an embedded shell script"#,
        ))
        .stdout(predicate::str::contains(r#"hello from an asset directory"#));
    Ok(())
}

// Test running `./golem -a ./../bin/golem_cli_test/ -a ./../bin/golem_cli_test_shadow/`. Should fail
#[test]
fn test_golem_main_loaded_files_shadow() -> anyhow::Result<()> {
    let mut cmd = Command::new(cargo_bin!("golem"));
    cmd.arg("-a");
    cmd.arg(GOLEM_CLI_TEST_DIR);
    cmd.arg("-a");
    cmd.arg(format!("{GOLEM_CLI_TEST_DIR}_shadow"));
    cmd.assert().failure().stderr(predicate::str::contains(
        r#"Error: asset collision detected."#,
    ));
    Ok(())
}

// Test running `./golem` to execute embedded scripts.
#[test]
fn test_golem_main_embedded_files() -> anyhow::Result<()> {
    let mut cmd = Command::new(cargo_bin!("golem"));

    cmd.assert()
        .success()
        .stdout(predicate::str::contains(r#"This script just prints"#));

    Ok(())
}
