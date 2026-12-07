//! What more voices cost: the synth's time per block of 128 samples (as the browser's audio
//! worklet asks for them) with no notes, 8 and 16 notes sounding, on a light preset, a plain one
//! and the heaviest pads, at "Polyphony" 8 and 16, against the time a block lasts at 48 kHz.
//! A voice with no note is skipped, so a synth set to 16 that plays 8 costs what one set to 8
//! does. `cargo run --release --example voices` (native code: the WebAssembly in a browser runs
//! somewhat slower, in proportion).

use fledge_synth::params::{index_of, param};
use fledge_synth::presets::PRESETS;
use fledge_synth::synth::{Synth, BLOCK};
use std::time::Instant;

const SR: f32 = 48000.0;
/// Blocks timed per case (about 21 s of sound), after as many to settle
const BLOCKS: usize = 8000;

/// Microseconds per block for `preset` at "Polyphony" `poly` (its place in the list) with
/// `notes` held: the best of three runs (the least disturbed by anything else on the machine)
fn cost(preset: &str, poly: f32, notes: usize) -> f64 {
    let mut best = f64::MAX;
    for _ in 0..3 {
        let mut s = Synth::new(SR);
        s.set_tempo(120.0);
        s.params = PRESETS.iter().find(|p| p.name == preset).unwrap().values();
        let i = index_of("Polyphony").unwrap();
        s.params[i] = param(i).kind.normal(poly);
        // (Held for good: the sustain at its level, every one sounding the whole time)
        s.params[index_of("Amp sustain").unwrap()] = 1.0;
        for k in 0..notes {
            s.midi(0x90, 40 + 3 * k as u8, 100);
        }
        for _ in 0..BLOCKS / 4 {
            s.process(BLOCK);
        }
        let t = Instant::now();
        let mut sink = 0.0f32;
        for _ in 0..BLOCKS {
            s.process(BLOCK);
            sink += s.out[0][0];
        }
        let us = t.elapsed().as_secs_f64() * 1e6 / BLOCKS as f64;
        std::hint::black_box(sink);
        best = best.min(us);
    }
    best
}

fn main() {
    let budget = BLOCK as f64 / SR as f64 * 1e6;
    println!("One block of {BLOCK} samples lasts {budget:.0} µs at 48 kHz\n");
    println!("{:22} {:>10} {:>8} {:>12} {:>8}", "preset", "Polyphony", "notes", "µs / block", "of it");
    for preset in ["Keys/Harp Pluck", "Init saw", "Pad/Choir", "Pad/Evolving"] {
        for (poly, label, notes) in [(0.0, 8, 0), (2.0, 16, 0), (0.0, 8, 8), (2.0, 16, 8), (2.0, 16, 16)] {
            let us = cost(preset, poly, notes);
            println!("{preset:22} {label:>10} {notes:>8} {us:>12.1} {:>7.1}%", 100.0 * us / budget);
        }
        println!();
    }
}
