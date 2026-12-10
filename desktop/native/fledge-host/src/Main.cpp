// fledge-host: the Fledgetone desktop app's plugin host. The app starts one of these per VST3
// plugin it plays (desktop/pluginHost.cjs), so a plugin that crashes takes only itself down, and
// once with --scan to list what's installed.
//
//   fledge-host --scan <file.json>
//       Writes the installed VST3 plugins to the file as JSON, then quits. (A file, not the
//       console: plugins print to the console while they load, which would get in the way.)
//   fledge-host --play --file <bundle.vst3> --uid <8 hex> --rate <Hz> --block <frames> --in <name> --out <name>
//       Loads the plugin and plays it for the studio over the app's two channels (Pipe.h): JSON
//       messages and render requests come in on --in, sound and answers go out on --out. It
//       quits when the app closes the channels or says "quit". With --offline it plays for a render
//       (an export): asked for its sound as fast as it can make it, not as the studio plays.
//
// SPDX-License-Identifier: GPL-3.0-or-later
#include "Pipe.h"
#include "PluginRunner.h"
#include "Scan.h"

#include <juce_gui_basics/juce_gui_basics.h>

#include <atomic>
#include <thread>

namespace
{

juce::String argAfter (const juce::StringArray& args, const juce::String& name)
{
    const int i = args.indexOf (name);
    return i >= 0 && i + 1 < args.size() ? args[i + 1].unquoted() : juce::String();
}

juce::String jsonOf (const juce::var& v) { return juce::JSON::toString (v, true); }

juce::var message (const char* type, const juce::String& text)
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("t", type);
    o->setProperty ("message", text);
    return juce::var (o);
}

} // namespace

class FledgeHostApplication final : public juce::JUCEApplication
{
public:
    const juce::String getApplicationName() override { return "fledge-host"; }
    const juce::String getApplicationVersion() override { return JUCE_APPLICATION_VERSION_STRING; }
    bool moreThanOneInstanceAllowed() override { return true; }

    void initialise (const juce::String& commandLine) override
    {
        const auto args = juce::StringArray::fromTokens (commandLine, true);
        if (args.contains ("--scan"))
        {
            const juce::File file (argAfter (args, "--scan"));
            const bool ok = file.getFullPathName().isNotEmpty() && file.replaceWithText (fledge::scanInstalledPlugins());
            setApplicationReturnValue (ok ? 0 : 1);
            quit();
            return;
        }
        if (! args.contains ("--play"))
        {
            setApplicationReturnValue (2);
            quit();
            return;
        }

        const double rate = argAfter (args, "--rate").getDoubleValue();
        const int block = argAfter (args, "--block").getIntValue();
        if (! input.connect (argAfter (args, "--in").toStdString()) || ! output.connect (argAfter (args, "--out").toStdString()) || rate < 8000.0 || rate > 384000.0 || block < 16 || block > 4096)
        {
            setApplicationReturnValue (3);
            quit();
            return;
        }

        runner = std::make_unique<fledge::PluginRunner> (output, rate, block);
        juce::PluginDescription description;
        const auto file = argAfter (args, "--file");
        const auto uid = argAfter (args, "--uid");
        juce::String error;
        if (! fledge::findPlugin (file, uid, description))
            error = "it isn't in " + file + " any more";
        else
            error = runner->load (description, args.contains ("--offline"));
        if (error.isNotEmpty())
        {
            output.writeJson (jsonOf (message ("error", error)).toStdString());
            setApplicationReturnValue (4);
            quit();
            return;
        }
        output.writeJson (jsonOf (runner->describe()).toStdString());
        reader = std::thread ([this] { readLoop(); });
    }

    void shutdown() override
    {
        // (The reader has stopped by now unless the app is being closed from outside: then its read
        // is woken first)
        stopping = true;
        fledge::Pipe::cancelRead (reader);
        input.close();
        if (reader.joinable())
            reader.join();
        runner.reset();
        output.close();
    }

    void systemRequestedQuit() override { quit(); }
    void anotherInstanceStarted (const juce::String&) override {}

private:
    /** Read the app's messages until the channel closes: sound and notes here, the rest on the message thread. */
    void readLoop()
    {
        fledge::Pipe::raiseThisThread();
        fledge::FrameKind kind {};
        std::vector<std::uint8_t> body;
        while (input.readFrame (kind, body))
        {
            if (kind != fledge::FrameKind::json)
                continue;
            const auto m = juce::JSON::parse (juce::String::fromUTF8 (reinterpret_cast<const char*> (body.data()), static_cast<int> (body.size())));
            const auto type = m["t"].toString();
            if (type == "render")
                runner->render (static_cast<juce::int64> (m["from"]), static_cast<juce::int64> (m["upTo"]));
            else if (type == "midi" || type == "param" || type == "tempo")
                runner->addEvent (m);
            else if (type == "clear")
                runner->clearEvents();
            else if (type == "quit")
                break;
            else if (m.hasProperty ("id"))
                juce::MessageManager::callAsync ([this, m] { answer (m); });
        }
        stopping = true;
        juce::MessageManager::callAsync ([] { juce::JUCEApplication::quit(); });
    }

    /** A request that wants an answer (on the message thread): {"t", "id", ...} -> {"t": "reply", "id", "ok", ...}. */
    void answer (const juce::var& m)
    {
        if (stopping || runner == nullptr)
            return;
        auto* reply = new juce::DynamicObject();
        reply->setProperty ("t", "reply");
        reply->setProperty ("id", m["id"]);
        const auto type = m["t"].toString();
        bool ok = true;
        if (type == "getState")
            reply->setProperty ("data", runner->getState());
        else if (type == "setState")
            ok = runner->setState (m["data"].toString());
        else if (type == "params")
            reply->setProperty ("params", runner->parameters());
        else if (type == "programs")
            reply->setProperty ("programs", runner->programs());
        else if (type == "setProgram")
            ok = runner->setProgram (static_cast<int> (m["index"]));
        else if (type == "showEditor")
            runner->showEditor();
        else if (type == "closeEditor")
            runner->closeEditor();
        else
            ok = false;
        reply->setProperty ("ok", ok);
        output.writeJson (jsonOf (juce::var (reply)).toStdString());
    }

    fledge::Pipe input, output;
    std::unique_ptr<fledge::PluginRunner> runner;
    std::thread reader;
    std::atomic<bool> stopping { false };
};

START_JUCE_APPLICATION (FledgeHostApplication)
