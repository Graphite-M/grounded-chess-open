//! Embeds the R9 network file in the engine and checks that its size matches the
//! architecture the engine computes: (768 inputs -> 1024) x 2 perspectives -> 1 output, int16.
//!
//! Environment:
//!   EVALFILE   path of the network file; a relative path is taken from the crate root.
//!              Default: the R9 network bundled at ../network/r9.bin.
//!   SEARCH_EVAL_PERCENT   factor, in percent, applied to the evaluation handed to the search
//!              (25 to 400, default 100 = the raw network evaluation).

use std::{env, fs, path::PathBuf, process};

const DEFAULT_EVALFILE: &str = "../network/r9.bin";

const INPUTS: u64 = if cfg!(feature = "compact-king") { 4 * 768 } else { 768 };
const HIDDEN: u64 = if cfg!(feature = "king-512") { 512 } else if cfg!(feature = "compact-king") { 256 } else { 1024 };

/// Feature weights, feature biases, two output weight vectors and one output bias, all int16,
/// in a struct aligned to 64 bytes.
const fn expected_bytes() -> u64 {
    let raw = 2 * (INPUTS * HIDDEN + 3 * HIDDEN) + 2;
    raw.div_ceil(64) * 64
}

fn fail(message: &str) -> ! {
    eprintln!("error: {message}");
    process::exit(1);
}

fn packed_network(original: &[u8]) -> Vec<u8> {
    let input_end = (INPUTS * HIDDEN * 2) as usize;
    let mut result = Vec::with_capacity(original.len() / 2);
    for pair in original[..input_end].chunks_exact(2) {
        let value = i16::from_le_bytes([pair[0], pair[1]]);
        if (-127..=127).contains(&value) {
            result.push(value as i8 as u8);
        } else {
            result.push(0x80);
            result.extend_from_slice(pair);
        }
    }
    result.extend_from_slice(&original[input_end..]);
    result
}

#[cfg(test)]
mod packing_tests {
    use super::{expected_bytes, packed_network, HIDDEN, INPUTS};

    #[test]
    fn every_i16_and_the_unencoded_tail_round_trip() {
        let count = (HIDDEN * INPUTS) as usize;
        let mut raw = Vec::with_capacity(expected_bytes() as usize);
        for n in 0..count {
            raw.extend_from_slice(&(n as i16).to_le_bytes());
        }
        raw.resize(expected_bytes() as usize, 0x5d);
        let packed = packed_network(&raw);
        let mut encoded = packed.iter().copied();
        for word in raw[..2*count].chunks_exact(2) {
            let prefix = encoded.next().unwrap();
            let actual = match prefix {
                0x80 => i16::from_le_bytes([encoded.next().unwrap(), encoded.next().unwrap()]),
                v => i16::from(v as i8),
            };
            assert_eq!(actual.to_le_bytes().as_slice(), word);
        }
        assert!(encoded.eq(raw[2*count..].iter().copied()));
    }
}

fn check_dot_weights(bytes: &[u8]) {
    for pair in bytes.chunks_exact(2) {
        let weight = i16::from_le_bytes([pair[0], pair[1]]);
        if !(-127..=127).contains(&weight) {
            fail("the SIMD evaluator requires every output weight to be within -127..127");
        }
    }
}

fn main() {
    println!("cargo:rerun-if-env-changed=EVALFILE");
    println!("cargo:rerun-if-env-changed=SEARCH_EVAL_PERCENT");

    let percent_text = env::var("SEARCH_EVAL_PERCENT").unwrap_or_else(|_| "100".to_string());
    let percent = match percent_text.trim().parse::<i32>() {
        Ok(value) if (25..=400).contains(&value) => value,
        Ok(_) | Err(_) => fail(&format!(
            "SEARCH_EVAL_PERCENT must be a whole number from 25 to 400, got {percent_text:?}"
        )),
    };
    let out_dir = match env::var("OUT_DIR") {
        Ok(dir) => PathBuf::from(dir),
        Err(_) => fail("OUT_DIR is not set"),
    };
    if let Err(err) = fs::write(
        out_dir.join("search_eval.rs"),
        format!("pub const SEARCH_EVAL_PERCENT: i32 = {percent};\n"),
    ) {
        fail(&format!("cannot write the search evaluation factor: {err}"));
    }

    let manifest_dir = match env::var("CARGO_MANIFEST_DIR") {
        Ok(dir) => PathBuf::from(dir),
        Err(_) => fail("CARGO_MANIFEST_DIR is not set"),
    };
    let eval_file = env::var("EVALFILE").unwrap_or_else(|_| DEFAULT_EVALFILE.to_string());
    let net_path = manifest_dir.join(&eval_file);
    println!("cargo:rerun-if-changed={}", net_path.display());

    let actual = match fs::metadata(&net_path) {
        Ok(metadata) => metadata.len(),
        Err(err) => fail(&format!(
            "cannot read network file {} (EVALFILE): {err}",
            net_path.display()
        )),
    };
    let expected = expected_bytes();
    if actual != expected {
        fail(&format!(
            "network file {} has {actual} bytes, but the {INPUTS} -> {HIDDEN} x 2 -> 1 network of \
             LEM Chess Lite 2 needs exactly {expected} bytes; point EVALFILE at a matching file",
            net_path.display()
        ));
    }

    if env::var_os("CARGO_FEATURE_WASM_DOT").is_some() {
        let base = fs::read(&net_path).unwrap_or_else(|err| fail(&err.to_string()));
        let first = 2 * ((INPUTS + 1) * HIDDEN) as usize;
        let bytes_per_pair = 4 * HIDDEN as usize;
        check_dot_weights(&base[first..first + bytes_per_pair]);
        if env::var_os("CARGO_FEATURE_PHASE_HEADS").is_some() {
            let path = env::var_os("PHASE_HEAD_FILE").unwrap_or_else(|| fail("PHASE_HEAD_FILE is required"));
            println!("cargo:rerun-if-env-changed=PHASE_HEAD_FILE");
            let path = PathBuf::from(path);
            println!("cargo:rerun-if-changed={}", path.display());
            let phases = fs::read(path).unwrap_or_else(|err| fail(&err.to_string()));
            let stride = (bytes_per_pair + 2).div_ceil(64) * 64;
            if phases.len() != 8 * stride { fail("unexpected phase-head file size"); }
            for phase in phases.chunks_exact(stride) {
                check_dot_weights(&phase[..bytes_per_pair]);
            }
        }
    }

    let absolute = match net_path.canonicalize() {
        Ok(path) => path,
        Err(err) => fail(&format!(
            "cannot resolve network file {}: {err}",
            net_path.display()
        )),
    };
    let absolute = match absolute.to_str() {
        Some(text) => text.to_string(),
        None => fail(&format!(
            "network file path {} is not valid UTF-8",
            absolute.display()
        )),
    };
    println!("cargo:rustc-env=NETWORK_PATH={absolute}");
    if cfg!(feature = "packed-network") {
        let packed_path = out_dir.join("network.packed");
        let original = fs::read(&absolute).unwrap_or_else(|err| fail(&err.to_string()));
        fs::write(&packed_path, packed_network(&original)).unwrap_or_else(|err| fail(&err.to_string()));
        println!("cargo:rustc-env=PACKED_NETWORK_PATH={}", packed_path.display());
    }
}
