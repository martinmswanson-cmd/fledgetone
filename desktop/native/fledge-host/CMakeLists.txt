# fledge-host: the desktop app's plugin host, a small program that loads one VST3 plugin installed
# on the computer, opens its window, and renders its sound for the studio (docs/DESKTOP.md,
# "Plugins installed on this computer"). Built with JUCE, fetched here at a fixed tag.
#
#   cmake -S desktop/native/fledge-host -B desktop/native/fledge-host/build
#   cmake --build desktop/native/fledge-host/build --config Release
#
# Licences: JUCE is used under its AGPLv3 option and the VST3 SDK inside it under MIT. Fledgetone's
# own code here is GPL-3.0-or-later, which GPL-3 section 13 lets be combined with AGPLv3 code, so
# the built program as a whole is under the AGPLv3 (README.md here, and the notices the desktop
# build ships).
cmake_minimum_required(VERSION 3.22)
project(fledge_host VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# (One program for every Windows machine: the C runtime built in, no Visual C++ redistributable to install)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

include(FetchContent)
# A fixed tag of JUCE 8 (the maintained 8.0 line, with its security fixes), never a moving branch,
# so every build is made from the same source
FetchContent_Declare(
  JUCE
  GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
  GIT_TAG 8.0.18-security
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(JUCE)

juce_add_gui_app(fledge-host
  PRODUCT_NAME "fledge-host"
  COMPANY_NAME "Fledgetone"
  VERSION ${PROJECT_VERSION}
)

target_sources(fledge-host PRIVATE
  src/Main.cpp
  src/Pipe.cpp
  src/PluginRunner.cpp
  src/Scan.cpp
)

target_compile_definitions(fledge-host PRIVATE
  JUCE_PLUGINHOST_VST3=1
  JUCE_PLUGINHOST_AU=0
  JUCE_PLUGINHOST_LADSPA=0
  JUCE_PLUGINHOST_LV2=0
  JUCE_WEB_BROWSER=0
  JUCE_USE_CURL=0
  JUCE_APPLICATION_NAME_STRING="fledge-host"
  JUCE_APPLICATION_VERSION_STRING="${PROJECT_VERSION}"
)

target_link_libraries(fledge-host PRIVATE
  juce::juce_audio_processors
  juce::juce_gui_basics
  juce::juce_recommended_config_flags
  juce::juce_recommended_lto_flags
  juce::juce_recommended_warning_flags
)
