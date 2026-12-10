// One VST3 plugin playing for the studio: loaded, prepared at the studio's sample rate, fed the
// notes, controls and tempo the studio sends, and rendered block by block when the studio asks.
//
// Time is the studio's audio clock counted in frames (its AudioContext's currentFrame), never this
// program's own: the studio's AudioWorklet asks for sound "up to frame N" a little ahead of when
// it plays it, and every note carries the frame it belongs at. A note that arrives in time lands on
// its exact frame; one that arrives after its frame was rendered (a key played live) plays at the
// start of the next block rendered, and is counted as late (the stats message).
//
// Threads: the plugin is made, asked for its settings and shown on JUCE's message thread (VST3
// asks for that); it renders on the thread that reads the channel. `lock` keeps the two apart.
//
// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "Pipe.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <memory>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace fledge
{

class PluginRunner final : private juce::AudioPlayHead
{
public:
    PluginRunner (Pipe& out, double sampleRate, int blockSize);
    ~PluginRunner() override;

    /**
     * Load and prepare the plugin (message thread). An empty string, or why it couldn't. With
     * `offline`, for a render (an export): the plugin is told so (setNonRealtime), so one that streams
     * its samples from disk loads each in full rather than skip what isn't ready in time.
     */
    juce::String load (const juce::PluginDescription& description, bool offline = false);

    /** What the app is told once the plugin is ready (name, latency, ...). */
    juce::var describe() const;

    // --- On the reading thread ---

    /** A note, a control, a parameter or the tempo, for its frame (kinds "midi", "param", "tempo"). */
    void addEvent (const juce::var& message);
    /** Drop every event not played yet (the song stopped or jumped). */
    void clearEvents();
    /** Render from the next frame due (or `from`, if that's later: the studio skipped ahead) up to `upTo`, and send it. */
    void render (juce::int64 from, juce::int64 upTo);

    // --- On the message thread ---

    juce::var getState();
    bool setState (const juce::String& base64);
    juce::var parameters();
    juce::var programs();
    bool setProgram (int index);
    void showEditor();
    void closeEditor();

private:
    struct Event
    {
        enum class Kind { midi, param, tempo };
        juce::int64 frame = 0;
        juce::uint64 order = 0;
        Kind kind = Kind::midi;
        juce::uint8 bytes[3] {};
        int param = -1;
        float value = 0.0f;
        double bpm = 120.0;
        bool playing = false;
        double beat = 0.0;
        bool hasBeat = false;
    };

    juce::Optional<PositionInfo> getPosition() const override;
    void applyTempo (const Event& e);
    void renderBlock (juce::int64 start);
    void sendStats();

    Pipe& out;
    const double sampleRate;
    const int blockSize;

    juce::AudioPluginFormatManager formats;
    std::unique_ptr<juce::AudioPluginInstance> plugin;
    juce::PluginDescription description;
    std::mutex lock;

    /** Parameters by the id the studio uses for them (the plugin's own parameter id). */
    std::unordered_map<std::string, int> paramIndex;

    // (Reading thread only, from here)
    std::vector<Event> pending;
    juce::uint64 eventOrder = 0;
    /** The next frame to render; -1 before the first request. */
    juce::int64 nextFrame = -1;
    juce::AudioBuffer<float> buffer;
    juce::MidiBuffer midi;
    std::vector<float> outgoing;

    /** The song's tempo and position, as last told (for the play head). */
    double bpm = 120.0;
    bool playing = false;
    juce::int64 beatFrame = 0;
    double beatAt = 0.0;
    juce::int64 blockStart = 0;

    // Stats, sent about once a second of sound
    juce::int64 framesSinceStats = 0;
    int lateEvents = 0;
    juce::int64 maxLateFrames = 0;
    int skips = 0;
    juce::int64 skippedFrames = 0;
    double renderMaxMs = 0.0;
    double renderTotalMs = 0.0;
    int renderBlocks = 0;

    class EditorWindow;
    std::unique_ptr<EditorWindow> editorWindow;
};

} // namespace fledge
