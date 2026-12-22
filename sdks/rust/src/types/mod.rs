//! Every request, response and event type, as Rally sends and takes them.
//!
//! Request types are plain structs with `Default`, so a request names only
//! the fields it sets: the server owns defaults, and an unset field is left
//! out. Every object keeps fields this version does not name in `extra`, and
//! every open set of types or values has an `Other` variant, so a newer
//! server never breaks an older client.

pub(crate) mod macros;

mod common;
mod items;
mod responses;
mod sessions;

pub use common::*;
pub use items::*;
pub use responses::*;
pub use sessions::*;

#[cfg(test)]
mod tests;
