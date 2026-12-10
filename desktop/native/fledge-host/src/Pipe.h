// One end of a local channel to the desktop app (desktop/pluginHost.cjs), and the framing both
// sides use on it. The app listens on two channels per plugin, one for each direction (a named
// pipe on Windows, a Unix socket elsewhere), and this program connects to them. Two, not one:
// a blocking read and a write on the same Windows pipe handle wait for each other, and the
// renderer must be able to write sound while the reader waits for the next message.
//
// A frame is: 4 bytes length (little-endian, counting what follows), 1 byte kind, then the body.
// Kind 1 is a JSON message (UTF-8), kind 2 is sound (see PluginRunner::render).
//
// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace fledge
{

enum class FrameKind : std::uint8_t
{
    json = 1,
    audio = 2,
};

/** A connected channel end. Reading is for one thread; writes from any thread are serialised. */
class Pipe
{
public:
    Pipe() = default;
    ~Pipe();
    Pipe (const Pipe&) = delete;
    Pipe& operator= (const Pipe&) = delete;

    /** Connect to the app's channel `name` (letters, digits and '-' only). */
    bool connect (const std::string& name);
    void close();

    /** Read one frame (blocking). False once the channel is closed. */
    bool readFrame (FrameKind& kind, std::vector<std::uint8_t>& body);

    /** Write one frame whole. False if the channel is closed. */
    bool writeFrame (FrameKind kind, const void* body, std::size_t size);
    bool writeJson (const std::string& json) { return writeFrame (FrameKind::json, json.data(), json.size()); }

    /** Wake `reader` from a read it's blocked in (Windows; elsewhere closing the channel does). */
    static void cancelRead (std::thread& reader);

    /** Run the calling thread (the one that renders) ahead of the rest of the computer's work, where the system allows it. */
    static void raiseThisThread();

private:
    bool readExact (void* dest, std::size_t size);
    bool writeAll (const void* src, std::size_t size);

    std::mutex writeLock;
#if defined(_WIN32)
    void* handle = nullptr;
#else
    int fd = -1;
#endif
};

} // namespace fledge
