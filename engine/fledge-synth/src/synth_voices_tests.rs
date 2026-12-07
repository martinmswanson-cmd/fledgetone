//! Tests for "Polyphony" (8, 12 or 16 notes at once in Poly): a harp's arpeggio or pads played
//! over each other's tails keep their oldest notes at 16 where 8 cut them, notes only ever start
//! on the first "Polyphony" voices, a lower setting lets the notes past it finish (and a note
//! struck again there moves to the first ones), 16 notes are about as loud as 8, and a render
//! repeats exactly. (That a sound saved before the setting plays exactly as it did is
//! tests/legacy_sound.rs.)

use super::*;
use crate::presets::PRESETS;

const SR: f32 = 48000.0;

fn preset(name: &str) -> [f32; COUNT] {
    PRESETS.iter().find(|p| p.name == name).unwrap_or_else(|| panic!("no {name}")).values()
}

fn set(s: &mut Synth, name: &str, value: f32) {
    let i = p::index_of(name).unwrap_or_else(|| panic!("no {name}"));
    s.params[i] = param(i).kind.normal(value);
}

/// How many voices are sounding, and the highest one
fn sounding(s: &Synth) -> (usize, Option<usize>) {
    let on: Vec<usize> = (0..VOICES).filter(|&i| s.voices[i].active).collect();
    (on.len(), on.last().copied())
}

/// Play `notes` as 16ths at 120 BPM (each let ring for a quarter note, as a harp's are) on `values` with "Polyphony" at `poly`
/// (its place in the list), then `tail` seconds more; the left and right channels, and the most
/// voices sounding at once (and the highest voice ever used).
fn arpeggio(values: [f32; COUNT], poly: f32, notes: &[u8], tail: f32) -> (Vec<f32>, Vec<f32>, usize, usize) {
    let mut s = Synth::new(SR);
    s.set_tempo(120.0);
    s.params = values;
    set(&mut s, "Polyphony", poly);
    let step = (0.125 * SR) as usize;
    let hold = (0.5 * SR) as usize;
    let total = notes.len() * step + (tail * SR) as usize;
    let (mut l, mut r) = (vec![], vec![]);
    let (mut most, mut highest) = (0, 0);
    let mut t = 0;
    while t < total {
        let k = t / step;
        if t % step == 0 && k < notes.len() {
            s.set_position(k as f64 / 4.0);
            s.midi(0x90, notes[k], 100);
        }
        if t >= hold && (t - hold) % step == 0 && (t - hold) / step < notes.len() {
            s.midi(0x80, notes[(t - hold) / step], 0);
        }
        // (Blocks end at each note-on and note-off)
        let to_on = step - t % step;
        let to_off = if t < hold { hold - t } else { step - (t - hold) % step };
        // (A quarter note is four steps: the next note-off falls on a note-on)
        let n = to_on.min(to_off).min(BLOCK).min(total - t);
        s.process(n);
        l.extend_from_slice(&s.out[0][..n]);
        r.extend_from_slice(&s.out[1][..n]);
        let (count, top) = sounding(&s);
        most = most.max(count);
        highest = highest.max(top.unwrap_or(0));
        t += n;
    }
    (l, r, most, highest)
}

/// Up and down two octaves of C major, then back to the bottom: 16 notes
const HARP: [u8; 16] = [48, 52, 55, 60, 64, 67, 72, 76, 79, 76, 72, 67, 64, 60, 55, 52];

#[test]
fn a_harp_arpeggio_keeps_its_oldest_notes_at_sixteen() {
    let harp = preset("Keys/Harp Pluck");
    let (l8, _, most8, _) = arpeggio(harp, 0.0, &HARP, 0.5);
    let (l16, _, most16, _) = arpeggio(harp, 2.0, &HARP, 0.5);
    eprintln!("most notes sounding: {most8} at 8, {most16} at 16");
    assert_eq!(most8, 8);
    assert!(most16 >= 11, "at 16, {most16} notes sounding at most");
    // The first note still rings (quietly, in its long release) when the ninth is struck at 16;
    // at 8 the ninth took its voice. So the two differ from the ninth note on, not before
    let ninth = 8 * (0.125 * SR) as usize;
    assert_eq!(l8[..ninth], l16[..ninth], "the same until a ninth note comes");
    assert_ne!(l8[ninth..ninth + 4800], l16[ninth..ninth + 4800]);
}

#[test]
fn notes_start_only_on_the_first_polyphony_voices() {
    let harp = preset("Keys/Harp Pluck");
    for (poly, n) in [(0.0, 8), (1.0, 12), (2.0, 16)] {
        let (_, _, most, highest) = arpeggio(harp, poly, &[HARP, HARP].concat(), 0.2);
        assert!(most <= n && highest < n, "Polyphony {n}: {most} sounding, voice {highest} used");
        // (Up to 13 ring at once on this one: every voice in use at 8 and 12)
        assert_eq!(most, n.min(13), "Polyphony {n}: voices in use on a long arpeggio");
    }
}

#[test]
fn fewer_notes_set_while_playing_lets_the_rest_finish() {
    let mut s = Synth::new(SR);
    s.params = preset("Pad/Choir");
    for k in 0..12u8 {
        s.midi(0x90, 48 + k, 100);
    }
    for _ in 0..40 {
        s.process(BLOCK);
    }
    assert_eq!(sounding(&s).0, 12);
    // Down to 8 with 12 held: the four past it go on sounding (no click), and a new note takes one
    // of the first 8
    set(&mut s, "Polyphony", 0.0);
    s.midi(0x90, 72, 100);
    s.process(BLOCK);
    let (count, top) = sounding(&s);
    assert_eq!((count, top), (12, Some(11)), "the voices past 8 still sound");
    assert!(s.voices[..8].iter().any(|v| v.pending == Some((72, 100.0 / 127.0))), "the new note waits on one of the first 8");
    // Let go: they all finish, and none starts again
    for k in 0..12u8 {
        s.midi(0x80, 48 + k, 0);
    }
    s.midi(0x80, 72, 0);
    for _ in 0..(6.0 * SR) as usize / BLOCK {
        s.process(BLOCK);
    }
    assert_eq!(sounding(&s).0, 0);
}

#[test]
fn sixteen_notes_render_the_same_every_time() {
    let pad = preset("Pad/Evolving");
    let notes = [HARP, HARP].concat();
    let (a, b, _, _) = arpeggio(pad, 2.0, &notes, 1.0);
    let (c, d, _, _) = arpeggio(pad, 2.0, &notes, 1.0);
    assert!(a == c && b == d);
}

#[test]
fn sixteen_notes_are_hardly_louder_than_eight() {
    // Every ringing preset's arpeggio at 16 notes against the same at 8: about as loud, and no
    // more of it pressed into the safety clipper's knee (0.6; it holds every peak under -1 dB
    // whatever comes in, so a peak says nothing)
    let total = (2 * (32 * (0.125 * SR) as usize + (0.5 * SR) as usize)) as f32;
    for name in crate::presets::MORE_VOICES {
        let level = |poly: f32| {
            let (l, r, _, _) = arpeggio(preset(name), poly, &[HARP, HARP].concat(), 0.5);
            let over = l.iter().chain(r.iter()).filter(|x| x.abs() > 0.6).count() as f32;
            let rms = (l.iter().chain(r.iter()).map(|x| x * x).sum::<f32>() / total).sqrt();
            (over, rms)
        };
        let (over8, rms8) = level(0.0);
        let (over16, rms16) = level(2.0);
        eprintln!("{name}: {over8} samples over the knee at 8, {over16} at 16; rms {rms8:.3}, {rms16:.3}");
        assert!(rms16 <= rms8 * 1.12, "{name}: {rms16} at 16 against {rms8} at 8 (over 1 dB louder)");
        assert!(over16 <= over8 * 1.6, "{name}: {over16} samples over the knee at 16 against {over8} at 8");
        assert!(over16 / total < 0.12, "{name}: {over16} of {total} samples over the knee at 16");
    }
}

#[test]
fn a_note_struck_again_on_a_voice_past_the_setting_moves_to_the_first_ones() {
    // Twelve notes held by the pedal on Pad/Choir (16), then down to 8, then, five times, the
    // four on voices 8 to 11 struck again and eight new notes played, as a riff under the pedal
    // would: the four past 8 let go (a 3 ms fade), and no more than 8 ever sound after that
    let mut s = Synth::new(SR);
    s.params = preset("Pad/Choir");
    s.midi(0xB0, 64, 127);
    for k in 0..12u8 {
        s.midi(0x90, 48 + k, 100);
        s.midi(0x80, 48 + k, 0);
    }
    for _ in 0..40 {
        s.process(BLOCK);
    }
    assert_eq!(sounding(&s), (12, Some(11)));
    let past: Vec<u8> = s.voices[8..12].iter().map(|v| v.note).collect();
    set(&mut s, "Polyphony", 0.0);
    for round in 0..5u8 {
        for &note in &past {
            s.midi(0x90, note, 100);
            s.midi(0x80, note, 0);
        }
        for k in 0..8u8 {
            s.midi(0x90, 72 + round * 8 + k, 100);
            s.midi(0x80, 72 + round * 8 + k, 0);
        }
        // (3 ms is 144 samples: two blocks)
        for _ in 0..2 {
            s.process(BLOCK);
        }
        let (count, top) = sounding(&s);
        assert!(count <= 8 && top.is_none_or(|t| t < 8), "round {round}: {count} sounding, voice {top:?} the highest");
        for _ in 0..20 {
            s.process(BLOCK);
        }
    }
}
