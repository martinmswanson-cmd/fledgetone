// The local channel to the desktop app: a named pipe on Windows, a Unix socket elsewhere (see
// Pipe.h for the framing). Only Windows has been tried so far.
//
// SPDX-License-Identifier: GPL-3.0-or-later
#include "Pipe.h"

#include <cstdlib>
#include <cstring>

#if defined(_WIN32)
 #ifndef WIN32_LEAN_AND_MEAN
  #define WIN32_LEAN_AND_MEAN
 #endif
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
#else
 #include <sys/socket.h>
 #include <sys/un.h>
 #include <unistd.h>
#endif

namespace fledge
{

/** The biggest frame either side sends (a plugin's saved settings can be a few MB). */
static constexpr std::uint32_t maxFrame = 64u * 1024u * 1024u;

static bool validName (const std::string& name)
{
    if (name.empty() || name.size() > 100)
        return false;
    for (char c : name)
        if (! ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-'))
            return false;
    return true;
}

Pipe::~Pipe() { close(); }

#if defined(_WIN32)

bool Pipe::connect (const std::string& name)
{
    if (! validName (name))
        return false;
    const auto path = std::string (R"(\\.\pipe\)") + name;
    // (Both ways asked for, though each end is used one way: Node's side of the pipe is duplex)
    auto h = CreateFileA (path.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    if (h == INVALID_HANDLE_VALUE)
        return false;
    handle = h;
    return true;
}

void Pipe::close()
{
    if (handle != nullptr)
    {
        CloseHandle (static_cast<HANDLE> (handle));
        handle = nullptr;
    }
}

void Pipe::raiseThisThread()
{
    SetThreadPriority (GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
}

void Pipe::cancelRead (std::thread& reader)
{
    if (reader.joinable())
        CancelSynchronousIo (static_cast<HANDLE> (reader.native_handle()));
}

bool Pipe::readExact (void* dest, std::size_t size)
{
    auto* p = static_cast<std::uint8_t*> (dest);
    while (size > 0)
    {
        DWORD got = 0;
        if (! ReadFile (static_cast<HANDLE> (handle), p, static_cast<DWORD> (size), &got, nullptr) || got == 0)
            return false;
        p += got;
        size -= got;
    }
    return true;
}

bool Pipe::writeAll (const void* src, std::size_t size)
{
    const auto* p = static_cast<const std::uint8_t*> (src);
    while (size > 0)
    {
        DWORD put = 0;
        if (! WriteFile (static_cast<HANDLE> (handle), p, static_cast<DWORD> (size), &put, nullptr) || put == 0)
            return false;
        p += put;
        size -= put;
    }
    return true;
}

#else

bool Pipe::connect (const std::string& name)
{
    if (! validName (name))
        return false;
    // The app makes the socket in the system's temporary folder under this name (pluginHost.cjs)
    const char* tmp = std::getenv ("TMPDIR");
    std::string path = std::string (tmp != nullptr ? tmp : "/tmp") + "/" + name + ".sock";
    sockaddr_un addr {};
    if (path.size() >= sizeof (addr.sun_path))
        return false;
    addr.sun_family = AF_UNIX;
    std::memcpy (addr.sun_path, path.c_str(), path.size() + 1);
    fd = ::socket (AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0)
        return false;
    if (::connect (fd, reinterpret_cast<sockaddr*> (&addr), sizeof (addr)) != 0)
    {
        close();
        return false;
    }
    return true;
}

void Pipe::raiseThisThread() {}

void Pipe::cancelRead (std::thread&) {}

void Pipe::close()
{
    if (fd >= 0)
    {
        ::close (fd);
        fd = -1;
    }
}

bool Pipe::readExact (void* dest, std::size_t size)
{
    auto* p = static_cast<std::uint8_t*> (dest);
    while (size > 0)
    {
        const auto got = ::read (fd, p, size);
        if (got <= 0)
            return false;
        p += got;
        size -= static_cast<std::size_t> (got);
    }
    return true;
}

bool Pipe::writeAll (const void* src, std::size_t size)
{
    const auto* p = static_cast<const std::uint8_t*> (src);
    while (size > 0)
    {
        const auto put = ::write (fd, p, size);
        if (put <= 0)
            return false;
        p += put;
        size -= static_cast<std::size_t> (put);
    }
    return true;
}

#endif

bool Pipe::readFrame (FrameKind& kind, std::vector<std::uint8_t>& body)
{
    std::uint8_t head[5];
    if (! readExact (head, sizeof (head)))
        return false;
    const std::uint32_t length = std::uint32_t (head[0]) | (std::uint32_t (head[1]) << 8) | (std::uint32_t (head[2]) << 16) | (std::uint32_t (head[3]) << 24);
    // (The length counts the kind byte too)
    if (length < 1 || length > maxFrame)
        return false;
    kind = static_cast<FrameKind> (head[4]);
    body.resize (length - 1);
    return body.empty() || readExact (body.data(), body.size());
}

bool Pipe::writeFrame (FrameKind kind, const void* body, std::size_t size)
{
    if (size + 1 > maxFrame)
        return false;
    const auto length = static_cast<std::uint32_t> (size + 1);
    const std::uint8_t head[5] = { std::uint8_t (length), std::uint8_t (length >> 8), std::uint8_t (length >> 16), std::uint8_t (length >> 24), std::uint8_t (kind) };
    const std::scoped_lock lock (writeLock);
    return writeAll (head, sizeof (head)) && (size == 0 || writeAll (body, size));
}

} // namespace fledge
