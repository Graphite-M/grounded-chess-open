//! Browser entry point. The worker and host ABI are shared with LEM Chess Lite.
#![cfg(target_arch = "wasm32")]

#[path = "../../silnik/src/platform.rs"]
mod platform;
#[path = "../../silnik/src/wasm_api.rs"]
mod wasm_api;

macro_rules! println {
    () => { crate::platform::emit("") };
    ($($args:tt)*) => { crate::platform::emit(&format!($($args)*)) };
}

pub mod board;
pub mod evaluation;
pub mod search;
pub mod tools;

pub const AUTHOR: &str = "Dan Kelsey";
pub const CONTRIBUTORS: &str = "Jonathan Hallström, Mattia Giambirtone";
pub const VERSION: &str = "3.0";

#[derive(Clone, Copy)]
pub struct Instant(u128);

impl Instant {
    fn now() -> Self {
        Self(platform::now_ms())
    }

    fn elapsed(self) -> std::time::Duration {
        Self::now().duration_since(self)
    }

    fn duration_since(self, earlier: Self) -> std::time::Duration {
        let millis = self.0.saturating_sub(earlier.0);
        std::time::Duration::from_millis(millis.try_into().unwrap_or(u64::MAX))
    }
}

mod engine {
    use crate::{board, tools::uci::UCI};

    pub struct Engine(UCI);

    pub enum Outcome {
        Continue,
        Quit,
    }

    impl Engine {
        pub fn new() -> Self {
            board::ray::init();
            board::cuckoo::init();
            Self(UCI::new())
        }

        pub fn command(&mut self, line: &str) -> Outcome {
            if self.0.command(line) {
                Outcome::Continue
            } else {
                Outcome::Quit
            }
        }
    }
}
