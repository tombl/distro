// SPDX-License-Identifier: MIT

//! Uses every part of tokio that needs the operating system, on several threads.

use std::process::Stdio;
use std::time::Duration;

use tokio::fs;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream, UdpSocket, UnixListener, UnixStream};
use tokio::process::Command;
use tokio::signal::unix::{SignalKind, signal};
use tokio::time::timeout;

type Result = std::io::Result<()>;

#[tokio::main(flavor = "multi_thread", worker_threads = 3)]
async fn main() -> Result {
    let part = std::env::args().nth(1).expect("a part to run");
    let run = async {
        match part.as_str() {
            "tcp" => tcp().await,
            "udp" => udp().await,
            "unix" => unix().await,
            "files" => files().await,
            "process" => process().await,
            "signal" => signals().await,
            "stdio" => stdio().await,
            _ => panic!("there is no part {part}"),
        }
    };
    timeout(Duration::from_secs(20), run).await.expect("it took too long")
}

async fn tcp() -> Result {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    tokio::spawn(async move {
        loop {
            let (mut client, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let (mut from, mut to) = client.split();
                tokio::io::copy(&mut from, &mut to).await.unwrap();
            });
        }
    });
    let clients: Vec<_> = (0..20u8)
        .map(|i| {
            tokio::spawn(async move {
                let mut server = TcpStream::connect(address).await.unwrap();
                server.set_nodelay(true).unwrap();
                server.write_all(&[i; 5000]).await.unwrap();
                server.shutdown().await.unwrap();
                let mut echo = Vec::new();
                server.read_to_end(&mut echo).await.unwrap();
                assert_eq!(echo, [i; 5000]);
            })
        })
        .collect();
    for client in clients {
        client.await?;
    }
    Ok(())
}

async fn udp() -> Result {
    let (a, b) = (UdpSocket::bind("127.0.0.1:0").await?, UdpSocket::bind("127.0.0.1:0").await?);
    a.send_to(b"ping", b.local_addr()?).await?;
    let mut buffer = [0; 16];
    let (length, from) = b.recv_from(&mut buffer).await?;
    assert_eq!((&buffer[..length], from), (&b"ping"[..], a.local_addr()?));
    Ok(())
}

async fn unix() -> Result {
    let listener = UnixListener::bind("socket")?;
    let server = tokio::spawn(async move {
        let (mut client, _) = listener.accept().await.unwrap();
        assert_eq!(client.peer_cred().unwrap().pid(), Some(std::process::id() as i32));
        client.write_all(b"hello\n").await.unwrap();
    });
    let mut line = String::new();
    BufReader::new(UnixStream::connect("socket").await?).read_line(&mut line).await?;
    assert_eq!(line, "hello\n");
    server.await?;
    Ok(())
}

async fn files() -> Result {
    fs::create_dir_all("dir/sub").await?;
    fs::write("dir/file", "text").await?;
    fs::rename("dir/file", "dir/renamed").await?;
    assert_eq!(fs::read_to_string("dir/renamed").await?, "text");
    let mut names = Vec::new();
    let mut entries = fs::read_dir("dir").await?;
    while let Some(entry) = entries.next_entry().await? {
        names.push(entry.file_name().into_string().unwrap());
    }
    names.sort();
    assert_eq!(names, ["renamed", "sub"]);
    fs::remove_dir_all("dir").await
}

async fn process() -> Result {
    let mut child = Command::new("tr")
        .args(["a-z", "A-Z"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    child.stdin.take().unwrap().write_all(b"shout\n").await?;
    let output = child.wait_with_output().await?;
    assert!(output.status.success());
    assert_eq!(output.stdout, b"SHOUT\n");

    // Several at once, which end in another order than they started.
    let children = (0..4).map(|i| {
        let command = format!("sleep 0.{}; exit {i}", 4 - i);
        tokio::spawn(async move { Command::new("sh").arg("-c").arg(command).status().await })
    });
    for (i, child) in children.collect::<Vec<_>>().into_iter().enumerate() {
        assert_eq!(child.await??.code(), Some(i as i32));
    }

    let mut sleep = Command::new("sleep").arg("1000").spawn()?;
    sleep.kill().await?;
    assert!(Command::new("does-not-exist").spawn().is_err());
    Ok(())
}

async fn signals() -> Result {
    let mut hangup = signal(SignalKind::hangup())?;
    let mut user = signal(SignalKind::user_defined1())?;
    println!("ready");
    for _ in 0..2 {
        tokio::select! {
            _ = hangup.recv() => println!("hangup"),
            _ = user.recv() => println!("user"),
        }
    }
    Ok(())
}

async fn stdio() -> Result {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut stdout = tokio::io::stdout();
    while let Some(line) = lines.next_line().await? {
        stdout.write_all(format!("{line}!\n").as_bytes()).await?;
    }
    stdout.flush().await
}
