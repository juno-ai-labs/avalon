//! The two shapes every open set on the wire takes: a string with known
//! values, and an object tagged by its `type` field. Both keep a value this
//! version does not know rather than failing on it, because Rally and the
//! models behind it add values over time.

/// A string enum with an `Other` variant that keeps unknown values.
macro_rules! string_enum {
    (
        $(#[$meta:meta])*
        pub enum $name:ident {
            $( $(#[$vmeta:meta])* $variant:ident => $value:literal, )*
        }
    ) => {
        $(#[$meta])*
        #[derive(Clone, Debug, PartialEq, Eq, Hash)]
        #[non_exhaustive]
        pub enum $name {
            $( $(#[$vmeta])* $variant, )*
            /// A value this version of the library does not know, kept as sent.
            Other(String),
        }

        impl $name {
            /// The value as it is on the wire.
            pub fn as_str(&self) -> &str {
                match self {
                    $( Self::$variant => $value, )*
                    Self::Other(value) => value,
                }
            }
        }

        impl From<&str> for $name {
            fn from(value: &str) -> Self {
                match value {
                    $( $value => Self::$variant, )*
                    other => Self::Other(other.to_owned()),
                }
            }
        }

        impl From<String> for $name {
            fn from(value: String) -> Self {
                match value.as_str() {
                    $( $value => Self::$variant, )*
                    _ => Self::Other(value),
                }
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                String::deserialize(deserializer).map(Self::from)
            }
        }
    };
}

/// An enum of objects tagged by their `type` field, with an `Other` variant
/// that keeps an object of an unknown type whole, `type` included.
///
/// `untyped` names the variant an object with no `type` field decodes as, or
/// is `None` when such an object is kept as `Other`.
macro_rules! tagged_enum {
    (
        untyped: $untyped:expr;
        $(#[$meta:meta])*
        pub enum $name:ident {
            $( $(#[$vmeta:meta])* $variant:ident($ty:ty) => $tag:literal, )*
        }
    ) => {
        $(#[$meta])*
        #[derive(Clone, Debug, PartialEq)]
        #[non_exhaustive]
        pub enum $name {
            $( $(#[$vmeta])* $variant($ty), )*
            /// An object of a type this version of the library does not know,
            /// kept whole, its `type` field included.
            Other(serde_json::Map<String, serde_json::Value>),
        }

        impl $name {
            /// The object's `type`, as it is on the wire.
            pub fn type_name(&self) -> &str {
                match self {
                    $( Self::$variant(_) => $tag, )*
                    Self::Other(map) => map.get("type").and_then(serde_json::Value::as_str).unwrap_or(""),
                }
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                match self {
                    $( Self::$variant(value) => $crate::types::macros::serialize_tagged($tag, value, serializer), )*
                    Self::Other(map) => serde::Serialize::serialize(map, serializer),
                }
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let mut map = <serde_json::Map<String, serde_json::Value> as serde::Deserialize>::deserialize(deserializer)?;
                let untyped: Option<&str> = $untyped;
                let tag = match map.get("type") {
                    Some(serde_json::Value::String(tag)) => Some(tag.clone()),
                    None => untyped.map(str::to_owned),
                    Some(_) => None,
                };
                match tag.as_deref() {
                    $(
                        Some($tag) => {
                            map.remove("type");
                            $crate::types::macros::deserialize_variant::<$ty, D::Error>($tag, map).map(Self::$variant)
                        }
                    )*
                    _ => Ok(Self::Other(map)),
                }
            }
        }
    };
}

pub(crate) use string_enum;
pub(crate) use tagged_enum;

/// Writes a variant's own fields with its `type` beside them.
pub(crate) fn serialize_tagged<T, S>(tag: &str, value: &T, serializer: S) -> Result<S::Ok, S::Error>
where
    T: serde::Serialize,
    S: serde::Serializer,
{
    use serde::ser::Error as _;
    match serde_json::to_value(value).map_err(S::Error::custom)? {
        serde_json::Value::Object(mut map) => {
            map.insert("type".to_owned(), serde_json::Value::String(tag.to_owned()));
            serde::Serialize::serialize(&map, serializer)
        }
        _ => Err(S::Error::custom(format!(
            "{tag}: a tagged value must serialize as an object"
        ))),
    }
}

/// Reads a variant's fields, naming its `type` in any error, so a failure says
/// which kind of object held the field it names.
pub(crate) fn deserialize_variant<T, E>(
    tag: &str,
    map: serde_json::Map<String, serde_json::Value>,
) -> Result<T, E>
where
    T: serde::de::DeserializeOwned,
    E: serde::de::Error,
{
    serde_json::from_value(serde_json::Value::Object(map))
        .map_err(|error| E::custom(format!("{tag}: {error}")))
}

/// `Option<Option<T>>` for a field whose absence and whose `null` mean
/// different things: `None` leaves it out, `Some(None)` sends `null`.
pub(crate) mod nullable {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub(crate) fn serialize<T: Serialize, S: Serializer>(
        value: &Option<Option<T>>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        match value {
            Some(inner) => inner.serialize(serializer),
            None => serializer.serialize_none(),
        }
    }

    pub(crate) fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(deserializer).map(Some)
    }
}
