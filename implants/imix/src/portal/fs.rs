use anyhow::Result;
use pb::portal::{
    FsError, FsOperation, FsPayload, FsRequest, FsResponse, Mote, fs_payload, mote::Payload,
};
use portal_stream::PayloadSequencer;
use std::sync::Arc;
use tokio::sync::mpsc;

#[cfg(unix)]
const MAX_PATH_BYTES: usize = if (libc::PATH_MAX as usize) < 4096 {
    libc::PATH_MAX as usize - 1
} else {
    4095
};
#[cfg(not(unix))]
const MAX_PATH_BYTES: usize = 4095;
const MAX_READ_BYTES: u32 = 64 * 1024;
const MAX_DIR_PAGE_ENTRIES: u32 = 256;

pub async fn handle_fs(
    first_mote: Mote,
    mut rx: mpsc::Receiver<Mote>,
    out_tx: mpsc::Sender<Mote>,
    sequencer: Arc<PayloadSequencer>,
) -> Result<()> {
    send_response(first_mote, &out_tx, &sequencer).await?;
    while let Some(mote) = rx.recv().await {
        send_response(mote, &out_tx, &sequencer).await?;
    }
    Ok(())
}

async fn send_response(
    mote: Mote,
    out_tx: &mpsc::Sender<Mote>,
    sequencer: &PayloadSequencer,
) -> Result<()> {
    let response = match mote.payload {
        Some(Payload::Fs(FsPayload {
            body: Some(fs_payload::Body::Request(request)),
        })) => {
            // process_request does blocking filesystem IO (stat, readdir,
            // pread). Running it inline on this task would block the tokio
            // worker thread it happens to be scheduled on, stalling every
            // other task co-located there (other beacons' portals, the C2
            // transport loop, etc.) for as long as a slow/hung mount takes
            // to answer. spawn_blocking moves it to the dedicated blocking
            // pool. Ordering is preserved: handle_fs awaits each
            // send_response to completion before processing the next mote
            // on this stream, so requests on one FS stream are still
            // answered strictly in order.
            let request_id = request.request_id;
            match tokio::task::spawn_blocking(move || process_request(request)).await {
                Ok(response) => response,
                Err(_) => FsResponse {
                    request_id,
                    error: FsError::Eio as i32,
                    ..Default::default()
                },
            }
        }
        Some(Payload::Bytes(bytes)) if bytes.kind == pb::portal::BytesPayloadKind::Close as i32 => {
            return Ok(());
        }
        _ => FsResponse {
            error: FsError::Einval as i32,
            ..Default::default()
        },
    };
    // Reserve channel capacity BEFORE taking a sequence number, and send with
    // no await in between. If this task is aborted (stream eviction) while
    // waiting for capacity, no sequence number is consumed, so the shared
    // sequencer never has a gap that would stall the peer's ordered reader.
    let permit = out_tx.reserve().await?;
    permit.send(Mote {
        stream_id: mote.stream_id,
        seq_id: sequencer.next_seq_id(),
        payload: Some(Payload::Fs(FsPayload {
            body: Some(fs_payload::Body::Response(response)),
        })),
    });
    Ok(())
}

fn process_request(request: FsRequest) -> FsResponse {
    let mut response = FsResponse {
        request_id: request.request_id,
        ..Default::default()
    };
    if request.request_id == 0
        || request.path.len() > MAX_PATH_BYTES
        || request.path.contains(&0)
        || !request.path.starts_with(b"/")
        || request
            .path
            .split(|byte| *byte == b'/')
            .any(|part| part == b"..")
    {
        response.error = FsError::Einval as i32;
        return response;
    }
    if request.operation == FsOperation::Read as i32
        && (request.size == 0 || request.size > MAX_READ_BYTES)
    {
        response.error = FsError::Einval as i32;
        return response;
    }
    if request.operation == FsOperation::Readdir as i32
        && (request.size == 0 || request.size > MAX_DIR_PAGE_ENTRIES)
    {
        response.error = FsError::Einval as i32;
        return response;
    }
    process_valid_request(&request, &mut response);
    response
}

/// Converts a resolved `std::fs::Metadata` into the wire `FsMetadata`. Shared
/// by the by-path `metadata()` lookup (getattr/readdir-root-check) and by
/// `DirEntryLike::metadata()` below, which stats directory entries directly
/// via the entry itself rather than re-resolving `dir/name` from scratch.
#[cfg(unix)]
fn metadata_to_proto(md: &std::fs::Metadata) -> pb::portal::FsMetadata {
    use pb::portal::{FsFileType, FsMetadata};
    use std::os::unix::fs::MetadataExt;

    let kind = md.file_type();
    FsMetadata {
        r#type: if kind.is_file() {
            FsFileType::Regular as i32
        } else if kind.is_dir() {
            FsFileType::Directory as i32
        } else if kind.is_symlink() {
            FsFileType::Symlink as i32
        } else {
            FsFileType::Other as i32
        },
        size: md.size(),
        mode: md.mode(),
        uid: md.uid(),
        gid: md.gid(),
        mtime_sec: md.mtime(),
        mtime_nsec: md.mtime_nsec() as u32,
        atime_sec: md.atime(),
        atime_nsec: md.atime_nsec() as u32,
        ctime_sec: md.ctime(),
        ctime_nsec: md.ctime_nsec() as u32,
        inode: md.ino(),
        nlink: md.nlink(),
        dev: md.dev(),
    }
}

/// A directory entry that can report its name cheaply and its metadata on
/// demand. Abstracting over `std::fs::DirEntry` (which has no public
/// constructor) lets `collect_directory_page`'s skip-before-stat behavior be
/// exercised with a counting fake in tests.
#[cfg(unix)]
trait DirEntryLike {
    fn file_name_bytes(&self) -> Vec<u8>;
    fn metadata(&self) -> std::io::Result<pb::portal::FsMetadata>;
}

#[cfg(unix)]
impl DirEntryLike for std::fs::DirEntry {
    fn file_name_bytes(&self) -> Vec<u8> {
        use std::os::unix::ffi::OsStrExt;
        self.file_name().as_bytes().to_vec()
    }
    fn metadata(&self) -> std::io::Result<pb::portal::FsMetadata> {
        // `DirEntry::metadata` is documented not to traverse a symlink entry
        // on Unix, but that guarantee is easy to lose track of across
        // platforms/versions and this is security-sensitive (a followed
        // symlink here would silently report the wrong file's attributes,
        // and could error out a whole readdir page on a dangling link).
        // Resolve explicitly via symlink_metadata on the entry's own path so
        // the lstat semantics are unambiguous and match the by-path
        // `metadata()` helper used for GETATTR.
        Ok(metadata_to_proto(&std::fs::symlink_metadata(self.path())?))
    }
}

#[cfg(unix)]
fn process_valid_request(request: &FsRequest, response: &mut FsResponse) {
    use pb::portal::FsMetadata;
    use std::fs::{self, File, OpenOptions};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::{FileExt, OpenOptionsExt};

    fn metadata(path: &std::path::Path) -> std::io::Result<FsMetadata> {
        Ok(metadata_to_proto(&fs::symlink_metadata(path)?))
    }

    let path = std::path::Path::new(std::ffi::OsStr::from_bytes(&request.path));
    let result: std::io::Result<()> = (|| {
        match FsOperation::try_from(request.operation).ok() {
            Some(FsOperation::Getattr) => response.metadata = Some(metadata(path)?),
            Some(FsOperation::Readdir) => {
                if !fs::metadata(path)?.is_dir() {
                    return Err(std::io::Error::from_raw_os_error(libc::ENOTDIR));
                }
                // fs::read_dir yields entries lazily, but collect_directory_page
                // only stats (via DirEntryLike::metadata) the entries it
                // actually keeps after applying the offset skip and page
                // size, so paging past the front of a large directory does
                // not stat every entry it skips over.
                let entries = fs::read_dir(path)?;
                collect_directory_page(entries, request.offset, request.size, response)?;
            }
            Some(FsOperation::Readlink) => {
                response.link_target = fs::read_link(path)?.as_os_str().as_bytes().to_vec();
            }
            Some(FsOperation::Read) => {
                let md = fs::symlink_metadata(path)?;
                if md.is_dir() {
                    return Err(std::io::Error::from_raw_os_error(libc::EISDIR));
                }
                if !md.is_file() {
                    return Err(std::io::Error::from_raw_os_error(libc::ENOTSUP));
                }
                // O_NOFOLLOW blocks a symlink swap. O_NONBLOCK prevents a
                // swapped FIFO from blocking before the descriptor type check.
                let file: File = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                    .open(path)?;
                let opened_metadata = file.metadata()?;
                if !opened_metadata.is_file() {
                    return Err(std::io::Error::from_raw_os_error(libc::ENOTSUP));
                }
                // Procfs/sysfs files report a size of 0 (or an otherwise
                // meaningless value) via stat even though they have real
                // content, so the length reported by stat can only be
                // trusted to short-circuit a read when it is nonzero. For
                // those files we must attempt the actual read and let the
                // kernel's own EOF (a zero-byte pread) decide, rather than
                // declaring EOF ourselves from a bogus length.
                if opened_metadata.len() > 0 && request.offset >= opened_metadata.len() {
                    return Ok(());
                }
                // pread offsets are off_t (i64); anything larger is past EOF.
                if request.offset > i64::MAX as u64 {
                    return Ok(());
                }
                let mut data = vec![0; request.size as usize];
                let count = file.read_at(&mut data, request.offset)?;
                data.truncate(count);
                response.data = data;
            }
            _ => return Err(std::io::Error::from_raw_os_error(libc::ENOTSUP)),
        }
        Ok(())
    })();
    if let Err(error) = result {
        response.error = map_error(&error) as i32;
        response.entries.clear();
        response.next_offset = 0;
        response.eof = false;
    }
}

#[cfg(unix)]
fn collect_directory_page<I, E>(
    entries: I,
    offset: u64,
    size: u32,
    response: &mut FsResponse,
) -> std::io::Result<()>
where
    I: Iterator<Item = std::io::Result<E>>,
    E: DirEntryLike,
{
    response.eof = true;
    response.next_offset = offset;
    for (index, entry) in entries.enumerate() {
        // Skip entries before the requested offset without stat-ing them:
        // DirEntryLike::metadata (a syscall for real directory entries) is
        // only called below, once an entry has cleared both the offset skip
        // and the page-size check.
        if (index as u64) < offset {
            continue;
        }
        if response.entries.len() == size as usize {
            response.eof = false;
            break;
        }
        response.next_offset = (index as u64).saturating_add(1);
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        match entry.metadata() {
            Ok(metadata) => response.entries.push(pb::portal::FsDirEntry {
                name: entry.file_name_bytes(),
                metadata: Some(metadata),
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(not(unix))]
fn process_valid_request(_request: &FsRequest, response: &mut FsResponse) {
    response.error = FsError::Enotsup as i32;
}

#[cfg(unix)]
fn map_error(error: &std::io::Error) -> FsError {
    match error.raw_os_error() {
        Some(libc::ENOENT) => FsError::Enoent,
        Some(libc::EACCES) | Some(libc::EPERM) => FsError::Eacces,
        Some(libc::ENOTDIR) => FsError::Enotdir,
        Some(libc::EISDIR) => FsError::Eisdir,
        Some(libc::EINVAL) => FsError::Einval,
        Some(libc::ENOTSUP) => FsError::Enotsup,
        Some(libc::ELOOP) => FsError::Eloop,
        Some(libc::ENAMETOOLONG) => FsError::Enametoolong,
        _ => FsError::Eio,
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use pb::portal::FsFileType;
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::os::unix::fs::symlink;

    fn request(operation: FsOperation, path: &std::path::Path) -> FsRequest {
        FsRequest {
            request_id: 42,
            operation: operation as i32,
            path: path.as_os_str().as_bytes().to_vec(),
            offset: 0,
            size: 64,
        }
    }

    #[test]
    fn read_only_operations_and_errors() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("data");
        let binary = b"hello\0\xffworld";
        std::fs::write(&file, binary).unwrap();
        let link = dir.path().join("link");
        symlink(&file, &link).unwrap();
        let socket = dir.path().join("socket");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();

        let attr = process_request(request(FsOperation::Getattr, &file));
        assert_eq!(attr.request_id, 42);
        assert_eq!(attr.error, FsError::Unspecified as i32);
        assert_eq!(attr.metadata.unwrap().r#type, FsFileType::Regular as i32);

        let link_attr = process_request(request(FsOperation::Getattr, &link));
        assert_eq!(
            link_attr.metadata.unwrap().r#type,
            FsFileType::Symlink as i32
        );
        let target = process_request(request(FsOperation::Readlink, &link));
        assert_eq!(target.link_target, file.as_os_str().as_encoded_bytes());
        let dangling = dir.path().join("dangling");
        symlink("missing", &dangling).unwrap();
        assert_eq!(
            process_request(request(FsOperation::Getattr, &dangling))
                .metadata
                .unwrap()
                .r#type,
            FsFileType::Symlink as i32
        );
        assert_eq!(
            process_request(request(FsOperation::Readlink, &dangling)).link_target,
            b"missing"
        );
        assert_eq!(
            process_request(request(FsOperation::Read, &link)).error,
            FsError::Enotsup as i32
        );

        let entries = process_request(request(FsOperation::Readdir, dir.path()));
        assert_eq!(entries.error, FsError::Unspecified as i32);
        assert_eq!(entries.entries.len(), 4);
        assert!(entries.eof);
        assert!(entries.entries.iter().any(|entry| entry.name == b"data"));

        let mut read = request(FsOperation::Read, &file);
        read.offset = 4;
        let result = process_request(read);
        assert_eq!(result.data, binary[4..]);
        let mut read = request(FsOperation::Read, &file);
        read.offset = binary.len() as u64;
        assert!(process_request(read).data.is_empty());
        let mut read = request(FsOperation::Read, &file);
        read.offset = u64::MAX;
        let result = process_request(read);
        assert_eq!(result.error, FsError::Unspecified as i32);
        assert!(result.data.is_empty());
        let empty = dir.path().join("empty");
        std::fs::write(&empty, b"").unwrap();
        let mut read = request(FsOperation::Read, &empty);
        read.offset = i64::MAX as u64 + 1;
        let result = process_request(read);
        assert_eq!(result.error, FsError::Unspecified as i32);
        assert!(result.data.is_empty());
        assert_eq!(
            process_request(request(FsOperation::Read, &socket)).error,
            FsError::Enotsup as i32
        );
        assert_eq!(
            process_request(request(FsOperation::Read, dir.path())).error,
            FsError::Eisdir as i32
        );
        assert_eq!(
            process_request(request(FsOperation::Readdir, &file)).error,
            FsError::Enotdir as i32
        );
        assert_eq!(
            process_request(request(FsOperation::Getattr, &dir.path().join("missing"))).error,
            FsError::Enoent as i32
        );
    }

    #[test]
    fn rejects_invalid_paths_and_read_sizes() {
        let mut req = request(FsOperation::Getattr, std::path::Path::new("/tmp"));
        req.path = b"relative".to_vec();
        assert_eq!(process_request(req.clone()).error, FsError::Einval as i32);
        req.path = b"/tmp/../etc".to_vec();
        assert_eq!(process_request(req.clone()).error, FsError::Einval as i32);
        req.path = b"/tmp/\0bad".to_vec();
        assert_eq!(process_request(req.clone()).error, FsError::Einval as i32);
        req.path = format!("/{}", "x".repeat(MAX_PATH_BYTES)).into_bytes();
        assert_eq!(process_request(req).error, FsError::Einval as i32);
        let mut req = request(FsOperation::Getattr, std::path::Path::new("/"));
        req.path = vec![b'/'; MAX_PATH_BYTES];
        assert_eq!(process_request(req).error, FsError::Unspecified as i32);

        let mut req = request(FsOperation::Read, std::path::Path::new("/tmp"));
        req.size = MAX_READ_BYTES + 1;
        assert_eq!(process_request(req.clone()).error, FsError::Einval as i32);
        req.size = 0;
        assert_eq!(process_request(req).error, FsError::Einval as i32);
        let mut req = request(FsOperation::Readdir, std::path::Path::new("/tmp"));
        req.size = MAX_DIR_PAGE_ENTRIES + 1;
        assert_eq!(process_request(req).error, FsError::Einval as i32);
        let mut req = request(FsOperation::Getattr, std::path::Path::new("/tmp"));
        req.request_id = 0;
        assert_eq!(process_request(req).error, FsError::Einval as i32);
        let req = request(FsOperation::Unspecified, std::path::Path::new("/tmp"));
        assert_eq!(process_request(req).error, FsError::Enotsup as i32);
    }

    #[test]
    fn non_utf8_paths_and_directory_pages() {
        let dir = tempfile::tempdir().unwrap();
        let name = std::ffi::OsString::from_vec(b"raw-\xff".to_vec());
        let file = dir.path().join(&name);
        std::fs::write(&file, b"data").unwrap();
        let attr = process_request(request(FsOperation::Getattr, &file));
        assert_eq!(attr.error, FsError::Unspecified as i32);
        assert_eq!(attr.metadata.unwrap().r#type, FsFileType::Regular as i32);
        let mut read = request(FsOperation::Read, &file);
        read.size = MAX_READ_BYTES;
        assert_eq!(process_request(read).data, b"data");

        for index in 0..5 {
            std::fs::write(dir.path().join(format!("file-{index}")), b"").unwrap();
        }
        let mut req = request(FsOperation::Readdir, dir.path());
        req.size = 2;
        let mut names = Vec::new();
        loop {
            let page = process_request(req.clone());
            assert_eq!(page.error, FsError::Unspecified as i32);
            assert!(page.entries.len() <= 2);
            names.extend(page.entries.into_iter().map(|entry| entry.name));
            if page.eof {
                break;
            }
            assert!(page.next_offset > req.offset);
            req.offset = page.next_offset;
        }
        assert_eq!(names.len(), 6);
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 6);
        assert!(names.contains(&name.as_bytes().to_vec()));
    }

    #[test]
    fn metadata_includes_dev_matching_the_real_filesystem() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("data");
        std::fs::write(&file, b"x").unwrap();
        let expected_dev = std::fs::metadata(&file).unwrap().dev();

        let attr = process_request(request(FsOperation::Getattr, &file));
        assert_eq!(attr.metadata.unwrap().dev, expected_dev);

        // Entries on the same filesystem share dev, so a consumer combining
        // (dev, inode) does not need to worry about them colliding with each
        // other just because the host happens to export more than one
        // filesystem (e.g. a bind-mounted /proc) under distinct dev values.
        let other_file = dir.path().join("other");
        std::fs::write(&other_file, b"y").unwrap();
        let other_attr = process_request(request(FsOperation::Getattr, &other_file));
        assert_eq!(other_attr.metadata.unwrap().dev, expected_dev);

        let entries = process_request(request(FsOperation::Readdir, dir.path()));
        assert_eq!(entries.error, FsError::Unspecified as i32);
        for entry in entries.entries {
            assert_eq!(entry.metadata.unwrap().dev, expected_dev);
        }
    }

    #[test]
    fn readdir_reports_symlink_entries_with_lstat_semantics() {
        // A readdir entry must report the symlink itself (type, size, etc. of
        // the link), not the file it points to, and a dangling target must
        // not error out the whole page: both require DirEntryLike::metadata
        // to behave like lstat rather than stat.
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target");
        std::fs::write(&target, b"hello").unwrap();
        symlink(&target, dir.path().join("link")).unwrap();
        symlink("missing", dir.path().join("dangling")).unwrap();

        let page = process_request(request(FsOperation::Readdir, dir.path()));
        assert_eq!(page.error, FsError::Unspecified as i32);
        assert!(page.eof);
        assert_eq!(page.entries.len(), 3);

        for entry in &page.entries {
            let metadata = entry.metadata.as_ref().unwrap();
            if entry.name == b"target" {
                assert_eq!(metadata.r#type, FsFileType::Regular as i32);
            } else {
                // Both "link" (resolvable) and "dangling" (not) must report
                // as symlinks, never as the regular file they point to and
                // never as an error.
                assert_eq!(
                    metadata.r#type,
                    FsFileType::Symlink as i32,
                    "entry {:?} must report symlink type via lstat, not follow the link",
                    entry.name
                );
            }
        }
    }

    #[test]
    fn maps_symlink_loop_and_long_name_errors() {
        let dir = tempfile::tempdir().unwrap();
        let loop_path = dir.path().join("loop");
        symlink("loop", &loop_path).unwrap();
        let nested = loop_path.join("child");
        assert_eq!(
            process_request(request(FsOperation::Getattr, &nested)).error,
            FsError::Eloop as i32
        );
        let long_name = dir.path().join("x".repeat(256));
        assert_eq!(
            process_request(request(FsOperation::Getattr, &long_name)).error,
            FsError::Enametoolong as i32
        );
    }

    #[test]
    fn directory_symlink_and_trailing_slash_follow_posix_lookup() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("directory");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("child"), b"x").unwrap();
        let link = root.path().join("link");
        symlink(&dir, &link).unwrap();
        let slash = std::path::PathBuf::from(format!("{}/", link.display()));

        let attr = process_request(request(FsOperation::Getattr, &link));
        assert_eq!(attr.metadata.unwrap().r#type, FsFileType::Symlink as i32);
        let attr = process_request(request(FsOperation::Getattr, &slash));
        assert_eq!(attr.metadata.unwrap().r#type, FsFileType::Directory as i32);
        let entries = process_request(request(FsOperation::Readdir, &link));
        assert_eq!(entries.error, FsError::Unspecified as i32);
        assert_eq!(entries.entries[0].name, b"child");
        assert_eq!(
            process_request(request(FsOperation::Readlink, &slash)).error,
            FsError::Einval as i32
        );
        assert_eq!(
            process_request(request(FsOperation::Read, &link)).error,
            FsError::Enotsup as i32
        );
        assert_eq!(
            process_request(request(FsOperation::Read, &slash)).error,
            FsError::Eisdir as i32
        );
    }

    #[test]
    fn vanished_directory_entry_keeps_page_and_advances_offset() {
        let counter = std::rc::Rc::new(std::cell::Cell::new(0));
        let make = |name: &str| FakeEntry {
            name: name.as_bytes().to_vec(),
            vanished: false,
            stat_calls: counter.clone(),
        };
        let entries = || {
            vec![
                Ok(make("first")),
                Err(std::io::Error::from(std::io::ErrorKind::NotFound)),
                Ok(make("second")),
                Ok(make("third")),
            ]
            .into_iter()
        };
        let mut page = FsResponse::default();
        collect_directory_page(entries(), 0, 2, &mut page).unwrap();
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].name, b"first");
        assert_eq!(page.entries[1].name, b"second");
        assert_eq!(page.next_offset, 3);
        assert!(!page.eof);

        let mut next_page = FsResponse::default();
        collect_directory_page(entries(), page.next_offset, 2, &mut next_page).unwrap();
        assert_eq!(next_page.entries.len(), 1);
        assert_eq!(next_page.entries[0].name, b"third");
        assert_eq!(next_page.next_offset, 4);
        assert!(next_page.eof);
    }

    /// A directory entry whose listing succeeded but that can be made to
    /// vanish at stat time (`metadata()` returns `NotFound`), and that
    /// counts how many times `metadata()` was actually called. Lets tests
    /// assert directly that `collect_directory_page` never stats an entry it
    /// skips because of the offset or page-size bound.
    #[derive(Clone)]
    struct FakeEntry {
        name: Vec<u8>,
        vanished: bool,
        stat_calls: std::rc::Rc<std::cell::Cell<usize>>,
    }
    impl DirEntryLike for FakeEntry {
        fn file_name_bytes(&self) -> Vec<u8> {
            self.name.clone()
        }
        fn metadata(&self) -> std::io::Result<pb::portal::FsMetadata> {
            self.stat_calls.set(self.stat_calls.get() + 1);
            if self.vanished {
                return Err(std::io::Error::from(std::io::ErrorKind::NotFound));
            }
            Ok(pb::portal::FsMetadata::default())
        }
    }

    #[test]
    fn directory_entry_vanishing_at_stat_time_is_skipped() {
        let counter = std::rc::Rc::new(std::cell::Cell::new(0));
        let entries = vec![
            Ok(FakeEntry {
                name: b"first".to_vec(),
                vanished: false,
                stat_calls: counter.clone(),
            }),
            Ok(FakeEntry {
                name: b"gone".to_vec(),
                vanished: true,
                stat_calls: counter.clone(),
            }),
            Ok(FakeEntry {
                name: b"third".to_vec(),
                vanished: false,
                stat_calls: counter.clone(),
            }),
        ];
        let mut page = FsResponse::default();
        collect_directory_page(entries.into_iter(), 0, 10, &mut page).unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|e| e.name.clone())
                .collect::<Vec<_>>(),
            vec![b"first".to_vec(), b"third".to_vec()]
        );
        assert!(page.eof);
    }

    #[test]
    fn collect_directory_page_does_not_stat_entries_skipped_by_offset() {
        let counter = std::rc::Rc::new(std::cell::Cell::new(0));
        let make = |name: &str| {
            Ok(FakeEntry {
                name: name.as_bytes().to_vec(),
                vanished: false,
                stat_calls: counter.clone(),
            })
        };
        let entries = vec![make("a"), make("b"), make("c"), make("d")];
        let mut page = FsResponse::default();
        // Page past the first two entries: only c and d should ever be stat-ed.
        collect_directory_page(entries.into_iter(), 2, 10, &mut page).unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|e| e.name.clone())
                .collect::<Vec<_>>(),
            vec![b"c".to_vec(), b"d".to_vec()]
        );
        assert_eq!(
            counter.get(),
            2,
            "entries before the requested offset must not be stat-ed"
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_procfs_file_reporting_zero_stat_size() {
        // procfs files report size 0 (or another meaningless value) via
        // stat even though they have real content; a read must not treat
        // that as an immediate EOF.
        let mut read = request(FsOperation::Read, std::path::Path::new("/proc/self/comm"));
        read.size = 4096;
        let result = process_request(read);
        assert_eq!(result.error, FsError::Unspecified as i32);
        assert!(!result.data.is_empty());
    }

    #[tokio::test]
    async fn replies_on_one_stream_with_request_ids_and_ordered_sequences() {
        let dir = tempfile::tempdir().unwrap();
        let (input_tx, input_rx) = mpsc::channel(2);
        let (output_tx, mut output_rx) = mpsc::channel(2);
        let stream_id = "host-fs".to_owned();
        let first = Mote {
            stream_id: stream_id.clone(),
            seq_id: 0,
            payload: Some(Payload::Fs(FsPayload {
                body: Some(fs_payload::Body::Request(request(
                    FsOperation::Getattr,
                    dir.path(),
                ))),
            })),
        };
        let task = tokio::spawn(handle_fs(
            first,
            input_rx,
            output_tx,
            Arc::new(PayloadSequencer::new(stream_id.clone())),
        ));
        input_tx
            .send(Mote {
                stream_id: stream_id.clone(),
                seq_id: 1,
                payload: Some(Payload::Fs(FsPayload { body: None })),
            })
            .await
            .unwrap();
        drop(input_tx);
        for (seq, error, id) in [(0, FsError::Unspecified, 42), (1, FsError::Einval, 0)] {
            let mote = output_rx.recv().await.unwrap();
            assert_eq!(mote.stream_id, stream_id);
            assert_eq!(mote.seq_id, seq);
            let Some(Payload::Fs(fs)) = mote.payload else {
                panic!("missing FS reply")
            };
            let Some(fs_payload::Body::Response(reply)) = fs.body else {
                panic!("missing response")
            };
            assert_eq!(reply.request_id, id);
            assert_eq!(reply.error, error as i32);
        }
        task.await.unwrap().unwrap();
    }
}
