// Finding the installed VST3 plugins. JUCE reads each bundle's moduleinfo.json where the plugin
// has one, and loads the module to ask it otherwise; a plugin that crashes while asked takes this
// scan down with it, which is why the app runs the scan as a program of its own.
//
// SPDX-License-Identifier: GPL-3.0-or-later
#include "Scan.h"

namespace fledge
{

juce::String pluginUid (const juce::PluginDescription& description)
{
    return juce::String::toHexString (description.uniqueId).paddedLeft ('0', 8);
}

juce::String scanInstalledPlugins()
{
    juce::VST3PluginFormat format;
    const auto paths = format.getDefaultLocationsToSearch();
    juce::Array<juce::var> list;
    for (const auto& file : format.searchPathsForPlugins (paths, true, false))
    {
        juce::OwnedArray<juce::PluginDescription> found;
        format.findAllTypesForFile (found, file);
        for (const auto* d : found)
        {
            auto* entry = new juce::DynamicObject();
            entry->setProperty ("uid", pluginUid (*d));
            entry->setProperty ("name", d->name);
            entry->setProperty ("vendor", d->manufacturerName);
            entry->setProperty ("version", d->version);
            entry->setProperty ("category", d->category);
            entry->setProperty ("instrument", d->isInstrument);
            entry->setProperty ("format", d->pluginFormatName);
            entry->setProperty ("file", d->fileOrIdentifier);
            list.add (juce::var (entry));
        }
    }
    return juce::JSON::toString (juce::var (list), true);
}

bool findPlugin (const juce::String& file, const juce::String& uid, juce::PluginDescription& out)
{
    juce::VST3PluginFormat format;
    juce::OwnedArray<juce::PluginDescription> found;
    format.findAllTypesForFile (found, file);
    for (const auto* d : found)
    {
        if (pluginUid (*d).equalsIgnoreCase (uid))
        {
            out = *d;
            return true;
        }
    }
    return false;
}

} // namespace fledge
