//! Every preset (and a fresh synth on its defaults, as an old saved sound without a preset loads)
//! sounds as it did before the per-note movement work: a riff of 16ths and a held chord are
//! rendered and summed up in short frames (left and right level, brightness, width), and compared
//! with the same numbers taken from the engine as it was (tests/data/legacy_sound.bin).
//!
//! The numbers were written by `write_legacy_sound` below, run on the engine before the change:
//! copy this file into that version's tests/ and run
//! `cargo test --release --test legacy_sound -- --ignored write_legacy_sound`.
//!
//! The same for the keyboard-range work (tests/data/range_sound.bin, every preset, the newer ones
//! too, written by `write_range_sound` on the engine before it): a sound saved before it, with
//! the values there were then, sounds as it did.
//!
//! And for "Polyphony" (tests/data/voices_sound.bin, written by `write_voices_sound` on the engine
//! before it): a crowd of notes, more than eight at once (a harp's arpeggio let ring, notes the
//! pedal holds, chords over the last one's tail), played by every preset and a fresh synth saved
//! before it, takes voices from the oldest notes as it did, eight at most.
//!
//! A change meant to improve every sound, old ones too (the finer wavetables, the levels and
//! the filters gliding a sample at a time, the drives at twice the rate, the low mids of the
//! driven basses eased), takes every file's numbers again: `rewrite_after_a_sound_change` below.

use fledge_synth::presets::PRESETS;
use fledge_synth::synth::{Synth, BLOCK};
use std::path::PathBuf;

const SR: f32 = 48000.0;
const FRAME: usize = 512;

fn data_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/legacy_sound.bin")
}

/// The same numbers for every preset (the newer ones too), taken from the engine before the
/// keyboard-range work: a sound saved then (with that many values) must sound as it did
fn range_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/range_sound.bin")
}

/// The same for "Polyphony": a crowd of notes (see `crowd`), every preset and a fresh synth, taken
/// from the engine before it (a sound saved then plays eight notes at once at most, as it did)
fn voices_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/voices_sound.bin")
}

/// The riff: (start in 16ths, length in 16ths, note, velocity). Two bars of 16ths at 140 BPM with
/// rests, repeats and jumps, then a held chord.
fn riff() -> Vec<(f32, f32, u8, u8)> {
    let notes = [36u8, 36, 48, 36, 39, 36, 43, 36, 36, 48, 46, 36, 41, 36, 34, 36];
    let mut out = vec![];
    for bar in 0..2 {
        for (i, &n) in notes.iter().enumerate() {
            if (bar == 1 && i == 5) || i == 11 {
                continue; // rests
            }
            let len = if i % 4 == 3 { 1.5 } else { 0.75 };
            out.push(((bar * 16 + i) as f32, len, n, 70 + ((i * 37) % 57) as u8));
        }
    }
    for n in [48u8, 55, 60, 63] {
        out.push((32.0, 8.0, n, 100));
    }
    out
}

/// Render `values` playing the riff; per frame: RMS left, RMS right, RMS of the mid's first
/// difference (brightness), RMS of the side.
pub fn fingerprint(values: &[f32], tempo: f32) -> Vec<f32> {
    let mut s = Synth::new(SR);
    s.set_tempo(tempo);
    for (i, v) in values.iter().enumerate() {
        if i < s.params.len() {
            s.params[i] = *v;
        }
    }
    let sixteenth = 60.0 / tempo / 4.0;
    let mut events: Vec<(usize, u8, u8, u8)> = vec![];
    for (at, len, n, vel) in riff() {
        events.push(((at * sixteenth * SR) as usize, 0x90, n, vel));
        events.push((((at + len) * sixteenth * SR) as usize, 0x80, n, 0));
    }
    events.sort_by_key(|e| (e.0, e.1 == 0x90));
    let total = ((40.0 * sixteenth + 0.8) * SR) as usize / FRAME * FRAME;
    let mut out = vec![];
    let mut acc = [0.0f64; 4];
    let mut prev = 0.0f32;
    let mut k = 0;
    let mut t = 0;
    while t < total {
        while k < events.len() && events[k].0 <= t {
            s.midi(events[k].1, events[k].2, events[k].3);
            k += 1;
        }
        let next = if k < events.len() { events[k].0.min(total) } else { total };
        let n = (next - t).clamp(1, BLOCK);
        s.process(n);
        for j in 0..n {
            let (l, r) = (s.out[0][j], s.out[1][j]);
            let mid = 0.5 * (l + r);
            acc[0] += (l * l) as f64;
            acc[1] += (r * r) as f64;
            acc[2] += ((mid - prev) * (mid - prev)) as f64;
            acc[3] += (0.25 * (l - r) * (l - r)) as f64;
            prev = mid;
            if (t + j + 1) % FRAME == 0 {
                for a in acc.iter_mut() {
                    out.push((*a / FRAME as f64).sqrt() as f32);
                    *a = 0.0;
                }
            }
        }
        t += n;
    }
    out
}

/// More notes at once than eight voices hold, at 140 BPM, as (start in 16ths, MIDI status, data 1,
/// data 2): a bar of a harp's arpeggio in 16ths, each let ring for a quarter note; a bar of 8ths
/// under the sustain pedal; then two chords of five, the second over the first one's tail.
fn crowd() -> Vec<(f32, u8, u8, u8)> {
    let mut out = vec![];
    let harp = [48u8, 52, 55, 60, 64, 67, 72, 76, 79, 84, 79, 76, 72, 67, 64, 60];
    for (i, &n) in harp.iter().enumerate() {
        out.push((i as f32, 0x90, n, 60 + ((i * 29) % 60) as u8));
        out.push((i as f32 + 4.0, 0x80, n, 0));
    }
    out.push((16.0, 0xB0, 64, 127));
    for (i, &n) in [50u8, 57, 62, 65, 69, 74, 77, 81].iter().enumerate() {
        out.push((16.0 + 2.0 * i as f32, 0x90, n, 90));
        out.push((17.5 + 2.0 * i as f32, 0x80, n, 0));
    }
    out.push((32.0, 0xB0, 64, 0));
    for (at, chord) in [(32.0f32, [45u8, 52, 57, 60, 64]), (36.0, [41, 48, 53, 57, 60])] {
        for n in chord {
            out.push((at, 0x90, n, 100));
            out.push((at + 6.0, 0x80, n, 0));
        }
    }
    out
}

/// `fingerprint` for the crowd: per 2048 samples, RMS left, RMS right, brightness, side.
pub fn crowd_fingerprint(values: &[f32], tempo: f32) -> Vec<f32> {
    const FRAME: usize = 2048;
    let mut s = Synth::new(SR);
    s.set_tempo(tempo);
    for (i, v) in values.iter().enumerate() {
        if i < s.params.len() {
            s.params[i] = *v;
        }
    }
    let sixteenth = 60.0 / tempo / 4.0;
    let events: Vec<(f32, usize, u8, u8, u8)> = {
        let mut e: Vec<_> = crowd().into_iter().map(|(at, st, a, b)| (at, (at * sixteenth * SR) as usize, st, a, b)).collect();
        // (Note-offs and the pedal before the notes struck at the same moment)
        e.sort_by_key(|e| (e.1, e.2 == 0x90));
        e
    };
    let total = ((44.0 * sixteenth + 1.5) * SR) as usize / FRAME * FRAME;
    let mut out = vec![];
    let mut acc = [0.0f64; 4];
    let mut prev = 0.0f32;
    let mut k = 0;
    let mut t = 0;
    while t < total {
        while k < events.len() && events[k].1 <= t {
            let (at, _, st, a, b) = events[k];
            if st == 0x90 {
                // (Where in the song, in beats, as the host says it with each note)
                s.set_position(at as f64 / 4.0);
            }
            s.midi(st, a, b);
            k += 1;
        }
        let next = if k < events.len() { events[k].1.min(total) } else { total };
        let n = (next - t).clamp(1, BLOCK);
        s.process(n);
        for j in 0..n {
            let (l, r) = (s.out[0][j], s.out[1][j]);
            let mid = 0.5 * (l + r);
            acc[0] += (l * l) as f64;
            acc[1] += (r * r) as f64;
            acc[2] += ((mid - prev) * (mid - prev)) as f64;
            acc[3] += (0.25 * (l - r) * (l - r)) as f64;
            prev = mid;
            if (t + j + 1) % FRAME == 0 {
                for a in acc.iter_mut() {
                    out.push((*a / FRAME as f64).sqrt() as f32);
                    *a = 0.0;
                }
            }
        }
        t += n;
    }
    out
}

fn defaults() -> Vec<f32> {
    let mut s = Synth::new(SR);
    let _ = &mut s;
    s.params.to_vec()
}

/// What was measured: (name, numbers), "(defaults)" first.
fn cases() -> Vec<(String, Vec<f32>)> {
    let mut v = vec![("(defaults)".to_string(), defaults())];
    for p in PRESETS {
        v.push((p.name.to_string(), p.values().to_vec()));
    }
    v
}

#[test]
#[ignore]
fn write_legacy_sound() {
    write_cases(&data_path(), &cases());
}

#[test]
#[ignore]
fn write_range_sound() {
    write_cases(&range_path(), &cases());
}

#[test]
#[ignore]
fn write_voices_sound() {
    write_cases_with(&voices_path(), &cases(), crowd_fingerprint);
}

fn write_cases(path: &std::path::Path, list: &[(String, Vec<f32>)]) {
    write_cases_with(path, list, fingerprint);
}

fn write_cases_with(path: &std::path::Path, list: &[(String, Vec<f32>)], fingerprint: fn(&[f32], f32) -> Vec<f32>) {
    let mut bytes: Vec<u8> = vec![];
    let count = defaults().len() as u32;
    bytes.extend_from_slice(&count.to_le_bytes());
    bytes.extend_from_slice(&(list.len() as u32).to_le_bytes());
    for (name, values) in list {
        bytes.extend_from_slice(&(name.len() as u32).to_le_bytes());
        bytes.extend_from_slice(name.as_bytes());
        let f = fingerprint(values, 140.0);
        bytes.extend_from_slice(&(f.len() as u32).to_le_bytes());
        for x in f {
            bytes.extend_from_slice(&x.to_le_bytes());
        }
    }
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, bytes).unwrap();
}

/// The numbers measured before, by case name, and the parameter count then.
fn measured() -> (usize, Vec<(String, Vec<f32>)>) {
    measured_at(&data_path())
}

fn measured_at(path: &std::path::Path) -> (usize, Vec<(String, Vec<f32>)>) {
    let b = std::fs::read(path).unwrap_or_else(|_| panic!("{}", path.display()));
    let u = |at: &mut usize| {
        let v = u32::from_le_bytes(b[*at..*at + 4].try_into().unwrap()) as usize;
        *at += 4;
        v
    };
    let mut at = 0;
    let count = u(&mut at);
    let cases = u(&mut at);
    let mut out = vec![];
    for _ in 0..cases {
        let n = u(&mut at);
        let name = String::from_utf8(b[at..at + n].to_vec()).unwrap();
        at += n;
        let len = u(&mut at);
        let f = (0..len).map(|i| f32::from_le_bytes(b[at + 4 * i..at + 4 * i + 4].try_into().unwrap())).collect();
        at += 4 * len;
        out.push((name, f));
    }
    (count, out)
}

#[test]
fn every_old_preset_and_old_saved_sound_sounds_as_before() {
    let (old_count, before) = measured();
    assert_eq!(old_count, fledge_synth::params::COUNT_V1);
    let mut worst = (0.0f32, String::new());
    let mut problems = vec![];
    for (name, want) in &before {
        compare(name, &legacy_values(name, old_count), want, &mut worst, &mut problems);
    }
    eprintln!("largest difference: {:.2e} ({})", worst.0, worst.1);
    assert!(problems.is_empty(), "{problems:#?}");
}

/// Every preset (the newer ones too) and a fresh synth, saved before the keyboard-range work
/// (with that many values) and loaded now, sounds as it did: the table levels step as they did,
/// a note's random start follows its pitch, the detune is the same in cents on every note, and
/// the presets have the filter key tracking they had
#[test]
fn every_sound_saved_before_the_keyboard_range_work_sounds_as_before() {
    let (old_count, before) = measured_at(&range_path());
    assert_eq!(old_count, fledge_synth::params::COUNT_V2);
    let mut worst = (0.0f32, String::new());
    let mut problems = vec![];
    for (name, want) in &before {
        compare(name, &range_values(name, old_count), want, &mut worst, &mut problems);
    }
    eprintln!("largest difference: {:.2e} ({})", worst.0, worst.1);
    assert!(problems.is_empty(), "{problems:#?}");
}

/// Every preset and a fresh synth, saved before "Polyphony" (with that many values) and loaded
/// now, plays a crowd of notes as it did: eight at once at most, the oldest giving way
#[test]
fn every_sound_saved_before_polyphony_plays_a_crowd_as_before() {
    let (old_count, before) = measured_at(&voices_path());
    assert_eq!(old_count, fledge_synth::params::COUNT_V3);
    let mut worst = (0.0f32, String::new());
    let mut problems = vec![];
    for (name, want) in &before {
        compare_with(name, &range_values(name, old_count), want, &mut worst, &mut problems, crowd_fingerprint);
    }
    eprintln!("largest difference: {:.2e} ({})", worst.0, worst.1);
    assert!(problems.is_empty(), "{problems:#?}");
}

/// A case of legacy_sound.bin as a song saved before the per-note movement work loads it now
fn legacy_values(name: &str, old_count: usize) -> Vec<f32> {
    if name == "(defaults)" {
        // An old saved sound without a preset: the defaults, as an old file has them, loaded
        // the way the host loads one (only its values, then the old ones' settings)
        let mut s = Synth::new(SR);
        let old: Vec<f32> = s.params[..old_count].to_vec();
        s.params[..old_count].copy_from_slice(&old);
        s.legacy(old_count);
        s.params.to_vec()
    } else {
        // (A song saved then has the preset as it was before the keyboard-range work changed it)
        let p = PRESETS.iter().find(|p| p.name == name).unwrap_or_else(|| panic!("{name} is gone"));
        p.values_before_range().to_vec()
    }
}

/// A case of range_sound.bin as a sound saved before the keyboard-range work loads it now (and
/// of voices_sound.bin as one saved before "Polyphony")
fn range_values(name: &str, old_count: usize) -> Vec<f32> {
    let full: Vec<f32> = if name == "(defaults)" {
        Synth::new(SR).params.to_vec()
    } else {
        let p = PRESETS.iter().find(|p| p.name == name).unwrap_or_else(|| panic!("{name} is gone"));
        // (Saved before the keyboard-range work, a preset had these values; saved after it and
        // before "Polyphony", the preset's own, the same as now in every value it had then)
        if old_count < fledge_synth::params::COUNT_V3 {
            p.values_before_range().to_vec()
        } else {
            p.values().to_vec()
        }
    };
    // Saved with only the values there were then, loaded the way the host loads it
    let mut s = Synth::new(SR);
    s.params[..old_count].copy_from_slice(&full[..old_count]);
    s.legacy(old_count);
    s.params.to_vec()
}

/// After a change meant to improve every sound, old ones included (finer wavetables, smoother
/// levels and filters, drives at twice the rate): every file's numbers taken again from the engine
/// as it is now, for the same cases loaded the same way, so from then on they hold the sounds to
/// the new numbers.
/// `cargo test --release --test legacy_sound -- --ignored rewrite_after_a_sound_change`
#[test]
#[ignore]
fn rewrite_after_a_sound_change() {
    type Print = fn(&[f32], f32) -> Vec<f32>;
    for (path, values, fingerprint) in [
        (data_path(), legacy_values as fn(&str, usize) -> Vec<f32>, fingerprint as Print),
        (range_path(), range_values, fingerprint),
        (voices_path(), range_values, crowd_fingerprint),
    ] {
        let (old_count, before) = measured_at(&path);
        let mut bytes: Vec<u8> = vec![];
        bytes.extend_from_slice(&(old_count as u32).to_le_bytes());
        bytes.extend_from_slice(&(before.len() as u32).to_le_bytes());
        for (name, _) in &before {
            bytes.extend_from_slice(&(name.len() as u32).to_le_bytes());
            bytes.extend_from_slice(name.as_bytes());
            let f = fingerprint(&values(name, old_count), 140.0);
            bytes.extend_from_slice(&(f.len() as u32).to_le_bytes());
            for x in f {
                bytes.extend_from_slice(&x.to_le_bytes());
            }
        }
        std::fs::write(&path, bytes).unwrap();
    }
}

/// Render `values`, compare with the numbers measured before (within 0.1 % in every frame)
fn compare(name: &str, values: &[f32], want: &[f32], worst: &mut (f32, String), problems: &mut Vec<String>) {
    compare_with(name, values, want, worst, problems, fingerprint);
}

fn compare_with(name: &str, values: &[f32], want: &[f32], worst: &mut (f32, String), problems: &mut Vec<String>, fingerprint: fn(&[f32], f32) -> Vec<f32>) {
    {
        let got = fingerprint(values, 140.0);
        assert_eq!(got.len(), want.len(), "{name}");
        // Within 0.01 dB in every frame that's louder than -60 dB; a quieter one within a
        // millionth of full level (-120 dB). Machines round the last digit of a sine or an
        // exponential differently, and in a near-silent frame that's more than 0.01 dB: GitHub's
        // checks read 0.26 % off this machine's numbers at -80 dB, with the same code
        for (i, (g, w)) in got.iter().zip(want.iter()).enumerate() {
            let err = (g - w).abs() / w.abs().max(1e-3);
            if err > worst.0 {
                *worst = (err, format!("{name} frame {} feature {}", i / 4, i % 4));
            }
            if err > 1e-3 {
                problems.push(format!("{name}: frame {} feature {}: {w} before, {g} now", i / 4, i % 4));
                break;
            }
        }
    }
}
