//! The D-Bus session bus, on which the services of the desktop live.

use std::sync::LazyLock;

use zbus::blocking::Connection;

/// Connecting may take a moment, so never touch this on the main thread.
pub(crate) static SESSION: LazyLock<Result<Connection, String>> =
    LazyLock::new(|| Connection::session().map_err(|error| error.to_string()));
