//! `file:` URIs, in which other programs name files.

/// The local path that a `file:` URI names.
pub(crate) fn path(uri: &str) -> Result<String, String> {
    let unreadable = || format!("Not a local file: {uri}");
    let rest = uri.strip_prefix("file:").ok_or_else(unreadable)?;
    // The host is empty or this machine. Some programs leave it out with its slashes.
    let encoded = match rest.strip_prefix("//") {
        Some(rest) => &rest[rest.find('/').ok_or_else(unreadable)?..],
        None if rest.starts_with('/') => rest,
        None => return Err(unreadable()),
    };
    let mut bytes = Vec::with_capacity(encoded.len());
    let mut rest = encoded.as_bytes();
    while let [first, tail @ ..] = rest {
        rest = tail;
        if *first != b'%' {
            bytes.push(*first);
            continue;
        }
        let digits = rest.get(..2).filter(|digits| digits.iter().all(u8::is_ascii_hexdigit))
            .and_then(|digits| std::str::from_utf8(digits).ok()).ok_or_else(unreadable)?;
        bytes.push(u8::from_str_radix(digits, 16).map_err(|_| unreadable())?);
        rest = &rest[2..];
    }
    String::from_utf8(bytes).map_err(|_| format!("This file name is not valid UTF-8: {uri}"))
}

/// The URI of an absolute path.
pub(crate) fn file(path: &str) -> String {
    let encoded = path.bytes().map(|byte| match byte {
        b'/' | b'.' | b'-' | b'_' | b'~' | b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => char::from(byte).to_string(),
        _ => format!("%{byte:02X}"),
    });
    format!("file://{}", encoded.collect::<String>())
}

/// The local files in a `text/uri-list`. Lines that start with # are comments.
pub(crate) fn paths(list: &str) -> Vec<String> {
    list.lines().map(str::trim).filter(|line| !line.starts_with('#')).filter_map(|line| path(line).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_path_survives_the_way_through_a_uri() {
        for expected in ["/a", "/tmp/with space/100%.txt", "/家/圖 😀.png", "/a#b?c&d", "/%41"] {
            let uri = file(expected);
            assert!(uri.is_ascii() && !uri.contains([' ', '#', '?']), "{uri}");
            for start in ["file://", "file://localhost", "file:"] {
                assert_eq!(path(&uri.replacen("file://", start, 1)).unwrap(), expected);
            }
        }
        for broken in ["https://example.com/a", "file://", "file:a", "file:///%4", "file:///%zz", "file:///%+1", "file:///%ff"] {
            assert!(path(broken).is_err(), "{broken}");
        }
    }

    #[test]
    fn a_list_skips_comments_and_what_is_not_a_file() {
        assert_eq!(paths("# made by hand\r\nfile:///a%20b\r\nhttps://example.com\r\nfile:///c\r\n"), ["/a b", "/c"]);
        assert!(paths("").is_empty());
    }
}
