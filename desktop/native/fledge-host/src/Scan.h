// Finding the VST3 plugins installed on the computer (fledge-host --scan): what the desktop app's
// Plugins menu lists, and how a saved song's plugin is found again on another computer.
//
// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

namespace fledge
{

/**
 * A plugin's id in a song: its VST3 class id, as JUCE's 32-bit hash of it, in 8 hex digits. The
 * same on every computer, unlike the file's path, so a song names its plugin and each computer
 * finds its own copy.
 */
juce::String pluginUid (const juce::PluginDescription& description);

/** Every VST3 plugin in the standard folders, as a JSON array (see Scan.cpp for the fields). */
juce::String scanInstalledPlugins();

/** The description of the plugin `uid` in `file` (a .vst3 bundle), or false if it isn't there. */
bool findPlugin (const juce::String& file, const juce::String& uid, juce::PluginDescription& out);

} // namespace fledge
