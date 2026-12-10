// One VST3 plugin playing for the studio (see PluginRunner.h): its events, its rendering, its
// settings and its window.
//
// SPDX-License-Identifier: GPL-3.0-or-later
#include "PluginRunner.h"

#include <algorithm>
#include <cstring>

namespace fledge
{

/** The plugin's own window, in a window of this program's that floats over the studio. */
class PluginRunner::EditorWindow final : public juce::DocumentWindow
{
public:
    EditorWindow (const juce::String& title, juce::AudioProcessorEditor* editor, std::function<void()> onClose)
        : DocumentWindow (title, juce::Colours::black, DocumentWindow::closeButton | DocumentWindow::minimiseButton), closed (std::move (onClose))
    {
        setUsingNativeTitleBar (true);
        setContentOwned (editor, true);
        setResizable (editor->isResizable(), false);
        // A plugin's window is worked beside the song, as in any studio program: kept above it
        setAlwaysOnTop (true);
        centreWithSize (getWidth(), getHeight());
    }

    void closeButtonPressed() override { closed(); }

private:
    std::function<void()> closed;
};

PluginRunner::PluginRunner (Pipe& o, double rate, int block) : out (o), sampleRate (rate), blockSize (block)
{
    formats.addFormat (std::make_unique<juce::VST3PluginFormat>());
    pending.reserve (1024);
}

PluginRunner::~PluginRunner()
{
    closeEditor();
    const std::scoped_lock guard (lock);
    if (plugin != nullptr)
        plugin->releaseResources();
    plugin.reset();
}

juce::String PluginRunner::load (const juce::PluginDescription& d, bool offline)
{
    juce::String error;
    auto made = formats.createPluginInstance (d, sampleRate, blockSize, error);
    if (made == nullptr)
        return error.isNotEmpty() ? error : juce::String ("the plugin didn't load");

    // Stereo out, and no sound in: these are instruments for now (effects come with Milestone 3)
    auto layout = made->getBusesLayout();
    for (auto& bus : layout.inputBuses)
        bus = juce::AudioChannelSet::disabled();
    if (! layout.outputBuses.isEmpty())
        layout.outputBuses.getReference (0) = juce::AudioChannelSet::stereo();
    if (! made->setBusesLayout (layout))
    {
        // (Some plugins insist on their own: keep their main output on, whatever its width)
        auto own = made->getBusesLayout();
        for (auto& bus : own.inputBuses)
            bus = juce::AudioChannelSet::disabled();
        made->setBusesLayout (own);
    }

    made->setPlayHead (this);
    made->setNonRealtime (offline);
    made->prepareToPlay (sampleRate, blockSize);

    const auto& params = made->getParameters();
    for (int i = 0; i < params.size(); ++i)
    {
        juce::String id;
        if (auto* hosted = dynamic_cast<juce::HostedAudioProcessorParameter*> (params[i]))
            id = hosted->getParameterID();
        if (id.isEmpty())
            id = juce::String (i);
        paramIndex[id.toStdString()] = i;
    }

    buffer.setSize (std::max ({ 2, made->getTotalNumInputChannels(), made->getTotalNumOutputChannels() }), blockSize);
    description = d;
    const std::scoped_lock guard (lock);
    plugin = std::move (made);
    return {};
}

juce::var PluginRunner::describe() const
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("t", "ready");
    o->setProperty ("name", description.name);
    o->setProperty ("vendor", description.manufacturerName);
    o->setProperty ("instrument", description.isInstrument);
    o->setProperty ("latency", plugin != nullptr ? plugin->getLatencySamples() : 0);
    o->setProperty ("outputs", plugin != nullptr ? plugin->getTotalNumOutputChannels() : 0);
    o->setProperty ("hasEditor", plugin != nullptr && plugin->hasEditor());
    o->setProperty ("sampleRate", sampleRate);
    o->setProperty ("blockSize", blockSize);
    return juce::var (o);
}

// --- Events and rendering (the reading thread) ---

void PluginRunner::addEvent (const juce::var& m)
{
    Event e;
    e.frame = static_cast<juce::int64> (m["f"]);
    e.order = eventOrder++;
    const auto kind = m["t"].toString();
    if (kind == "midi")
    {
        const auto* bytes = m["b"].getArray();
        if (bytes == nullptr || bytes->size() < 1 || bytes->size() > 3)
            return;
        e.kind = Event::Kind::midi;
        for (int i = 0; i < bytes->size(); ++i)
            e.bytes[i] = static_cast<juce::uint8> (static_cast<int> ((*bytes)[i]) & 0xff);
    }
    else if (kind == "param")
    {
        const auto found = paramIndex.find (m["id"].toString().toStdString());
        if (found == paramIndex.end())
            return;
        e.kind = Event::Kind::param;
        e.param = found->second;
        e.value = juce::jlimit (0.0f, 1.0f, static_cast<float> (static_cast<double> (m["v"])));
    }
    else if (kind == "tempo")
    {
        e.kind = Event::Kind::tempo;
        const double b = m["bpm"];
        e.bpm = b > 0.0 ? b : 120.0;
        e.playing = static_cast<bool> (m["playing"]);
        e.hasBeat = m.hasProperty ("beat");
        e.beat = e.hasBeat ? static_cast<double> (m["beat"]) : 0.0;
    }
    else
    {
        return;
    }
    // Kept in time order, and in the order sent for the same frame (a note off before the note on
    // that follows it)
    const auto at = std::upper_bound (pending.begin(), pending.end(), e, [] (const Event& a, const Event& b) { return a.frame < b.frame || (a.frame == b.frame && a.order < b.order); });
    pending.insert (at, e);
}

void PluginRunner::clearEvents()
{
    pending.clear();
}

void PluginRunner::applyTempo (const Event& e)
{
    bpm = e.bpm;
    playing = e.playing;
    if (e.hasBeat)
    {
        beatFrame = std::max (e.frame, blockStart);
        beatAt = e.beat;
    }
}

juce::Optional<juce::AudioPlayHead::PositionInfo> PluginRunner::getPosition() const
{
    PositionInfo info;
    info.setBpm (bpm);
    info.setIsPlaying (playing);
    info.setTimeInSamples (blockStart);
    info.setTimeInSeconds (static_cast<double> (blockStart) / sampleRate);
    info.setTimeSignature (juce::AudioPlayHead::TimeSignature {});
    if (playing)
        info.setPpqPosition (beatAt + static_cast<double> (blockStart - beatFrame) / sampleRate * bpm / 60.0);
    return info;
}

void PluginRunner::renderBlock (juce::int64 start)
{
    blockStart = start;
    const auto end = start + blockSize;
    midi.clear();
    std::size_t used = 0;
    for (; used < pending.size() && pending[used].frame < end; ++used)
    {
        const auto& e = pending[used];
        if (e.frame < start)
        {
            ++lateEvents;
            maxLateFrames = std::max (maxLateFrames, start - e.frame);
        }
        const int offset = static_cast<int> (std::max<juce::int64> (0, e.frame - start));
        switch (e.kind)
        {
            case Event::Kind::midi:
            {
                const int size = juce::MidiMessage::getMessageLengthFromFirstByte (e.bytes[0]);
                midi.addEvent (e.bytes, std::min (size, 3), offset);
                break;
            }
            case Event::Kind::param:
                // (At the block's start: VST3 has sample-exact automation, but 128 frames is 3 ms)
                if (auto* p = plugin->getParameters()[e.param])
                    p->setValue (e.value);
                break;
            case Event::Kind::tempo:
                applyTempo (e);
                break;
        }
    }
    pending.erase (pending.begin(), pending.begin() + static_cast<std::ptrdiff_t> (used));

    buffer.clear();
    plugin->processBlock (buffer, midi);
}

void PluginRunner::render (juce::int64 from, juce::int64 upTo)
{
    if (nextFrame < 0)
    {
        nextFrame = from;
        beatFrame = from;
    }
    else if (from > nextFrame)
    {
        // The studio played past what was rendered (this program was late, or the page was busy):
        // pick up where it is, rather than render sound it has already gone by
        ++skips;
        skippedFrames += from - nextFrame;
        nextFrame = from;
    }
    if (upTo <= nextFrame)
        return;

    const int blocks = static_cast<int> ((upTo - nextFrame + blockSize - 1) / blockSize);
    const int frames = blocks * blockSize;
    constexpr int channels = 2;
    outgoing.assign (static_cast<std::size_t> (channels * frames), 0.0f);
    const auto first = nextFrame;
    {
        const std::scoped_lock guard (lock);
        for (int b = 0; b < blocks; ++b)
        {
            const auto began = juce::Time::getMillisecondCounterHiRes();
            if (plugin != nullptr)
            {
                renderBlock (nextFrame);
                const int have = plugin->getTotalNumOutputChannels();
                for (int c = 0; c < channels; ++c)
                {
                    // (A mono plugin plays in both ears)
                    const int from_c = have == 0 ? -1 : std::min (c, have - 1);
                    if (from_c >= 0)
                        std::memcpy (outgoing.data() + static_cast<std::size_t> (c * frames + b * blockSize), buffer.getReadPointer (from_c), sizeof (float) * static_cast<std::size_t> (blockSize));
                }
            }
            const auto took = juce::Time::getMillisecondCounterHiRes() - began;
            renderMaxMs = std::max (renderMaxMs, took);
            renderTotalMs += took;
            ++renderBlocks;
            nextFrame += blockSize;
        }
    }

    // [f64 first frame][u32 frames][u32 channels][float32 frames, channel by channel]
    std::vector<std::uint8_t> body (16 + outgoing.size() * sizeof (float));
    const double firstAsDouble = static_cast<double> (first);
    const std::uint32_t head[2] = { static_cast<std::uint32_t> (frames), static_cast<std::uint32_t> (channels) };
    std::memcpy (body.data(), &firstAsDouble, 8);
    std::memcpy (body.data() + 8, head, 8);
    std::memcpy (body.data() + 16, outgoing.data(), outgoing.size() * sizeof (float));
    out.writeFrame (FrameKind::audio, body.data(), body.size());

    framesSinceStats += frames;
    if (framesSinceStats >= static_cast<juce::int64> (sampleRate))
        sendStats();
}

void PluginRunner::sendStats()
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("t", "stats");
    o->setProperty ("frames", framesSinceStats);
    o->setProperty ("lateEvents", lateEvents);
    o->setProperty ("maxLateFrames", maxLateFrames);
    o->setProperty ("skips", skips);
    o->setProperty ("skippedFrames", skippedFrames);
    o->setProperty ("renderMaxMs", renderMaxMs);
    o->setProperty ("renderAvgMs", renderBlocks > 0 ? renderTotalMs / renderBlocks : 0.0);
    o->setProperty ("blockMs", 1000.0 * blockSize / sampleRate);
    out.writeJson (juce::JSON::toString (juce::var (o), true).toStdString());
    framesSinceStats = 0;
    lateEvents = 0;
    maxLateFrames = 0;
    skips = 0;
    skippedFrames = 0;
    renderMaxMs = 0.0;
    renderTotalMs = 0.0;
    renderBlocks = 0;
}

// --- Settings, parameters and the window (the message thread) ---

juce::var PluginRunner::getState()
{
    juce::MemoryBlock data;
    {
        const std::scoped_lock guard (lock);
        if (plugin == nullptr)
            return {};
        plugin->getStateInformation (data);
    }
    return data.toBase64Encoding();
}

bool PluginRunner::setState (const juce::String& base64)
{
    juce::MemoryBlock data;
    if (! data.fromBase64Encoding (base64))
        return false;
    const std::scoped_lock guard (lock);
    if (plugin == nullptr)
        return false;
    plugin->setStateInformation (data.getData(), static_cast<int> (data.getSize()));
    return true;
}

juce::var PluginRunner::parameters()
{
    juce::Array<juce::var> list;
    if (plugin == nullptr)
        return list;
    for (const auto& [id, index] : paramIndex)
    {
        auto* p = plugin->getParameters()[index];
        if (p == nullptr)
            continue;
        auto* o = new juce::DynamicObject();
        o->setProperty ("id", juce::String (id));
        o->setProperty ("label", p->getName (60));
        o->setProperty ("value", p->getValue());
        o->setProperty ("default", p->getDefaultValue());
        o->setProperty ("steps", p->getNumSteps());
        o->setProperty ("automatable", p->isAutomatable());
        list.add (juce::var (o));
    }
    return list;
}

/** The plugin's own preset list, as VST3 offers it to hosts ("programs"). Many plugins list
 *  none and keep their presets inside their own window, so an empty list is normal. */
juce::var PluginRunner::programs()
{
    auto* o = new juce::DynamicObject();
    juce::Array<juce::var> names;
    if (plugin != nullptr)
    {
        const auto count = plugin->getNumPrograms();
        // (A plugin may claim thousands: the list stays short enough to send)
        for (int i = 0; i < juce::jmin (count, 4096); ++i)
            names.add (plugin->getProgramName (i));
        o->setProperty ("count", count);
        o->setProperty ("current", plugin->getCurrentProgram());
    }
    o->setProperty ("names", names);
    return juce::var (o);
}

bool PluginRunner::setProgram (int index)
{
    const std::scoped_lock guard (lock);
    if (plugin == nullptr || index < 0 || index >= plugin->getNumPrograms())
        return false;
    plugin->setCurrentProgram (index);
    return true;
}

void PluginRunner::showEditor()
{
    if (plugin == nullptr)
        return;
    if (editorWindow == nullptr)
    {
        auto* editor = plugin->hasEditor() ? plugin->createEditorAndMakeActive() : nullptr;
        if (editor == nullptr)
            editor = new juce::GenericAudioProcessorEditor (*plugin);
        editorWindow = std::make_unique<EditorWindow> (description.name, editor, [this] { juce::MessageManager::callAsync ([this] { closeEditor(); }); });
    }
    editorWindow->setVisible (true);
    editorWindow->toFront (true);
}

void PluginRunner::closeEditor()
{
    editorWindow.reset();
}

} // namespace fledge
