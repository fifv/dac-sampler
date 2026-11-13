cmake_minimum_required(VERSION 3.22)

#
# This file is generated only once,
# and is not re-generated if converter is called multiple times.
#
# User is free to modify the file as much as necessary
#

# Setup compiler settings
set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS ON)


# Define the build type
if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE "Debug")
endif()

# Set the project name
set(CMAKE_PROJECT_NAME dac-sampler)

# Enable compile command to ease indexing with e.g. clangd
set(CMAKE_EXPORT_COMPILE_COMMANDS TRUE)

# Core project settings
project(${CMAKE_PROJECT_NAME})
message("Build type: " ${CMAKE_BUILD_TYPE})

# Enable CMake support for ASM and C languages
enable_language(C ASM)

# Match Zig's C ABI for enums across the HAL/CMSIS boundary.
add_compile_options($<$<COMPILE_LANGUAGE:C>:-fno-short-enums>)

# Create an executable object type
add_executable(${CMAKE_PROJECT_NAME})

# Add STM32CubeMX generated sources
add_subdirectory(cmake/stm32cubemx)

find_program(ZIG_EXECUTABLE zig REQUIRED)
get_filename_component(STARM_BIN_DIR "${CMAKE_C_COMPILER}" DIRECTORY)
set(STARM_LIBC_INCLUDE "${STARM_BIN_DIR}/../lib/clang-runtimes/arm-none-eabi/include"
    CACHE PATH "ST Arm Clang C library headers for Zig translate-c")
if(NOT EXISTS "${STARM_LIBC_INCLUDE}/math.h")
    message(FATAL_ERROR "Set STARM_LIBC_INCLUDE to the toolchain C library headers")
endif()
file(GLOB_RECURSE ZIG_INPUTS CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/App/*.zig"
    "${CMAKE_CURRENT_SOURCE_DIR}/App/*.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/tools/*.zig"
    "${CMAKE_CURRENT_SOURCE_DIR}/Core/Inc/*.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/Drivers/*.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/Middlewares/*.h"
)
set(ZIG_OBJ "${CMAKE_CURRENT_BINARY_DIR}/zig-out/zig.o")
add_custom_command(
    OUTPUT "${ZIG_OBJ}"
    COMMAND "${ZIG_EXECUTABLE}" build
        "-Doptimize=$<IF:$<CONFIG:Debug>,Debug,ReleaseSmall>"
        "-Dlibc-include=${STARM_LIBC_INCLUDE}"
        -p "${CMAKE_CURRENT_BINARY_DIR}/zig-out"
        --cache-dir "${CMAKE_CURRENT_BINARY_DIR}/.zig-cache"
    DEPENDS ${ZIG_INPUTS} build.zig build.zig.zon
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
    COMMENT "Compiling Zig application"
    VERBATIM
)
target_sources(${CMAKE_PROJECT_NAME} PRIVATE "${ZIG_OBJ}")

# Link directories setup
target_link_directories(${CMAKE_PROJECT_NAME} PRIVATE
    # Add user defined library search paths
)

# Add sources to executable
target_sources(${CMAKE_PROJECT_NAME} PRIVATE
    App/Src/sampler.c
    App/Src/capture.c
    App/Src/usb_descriptors.c
    Vendor/tinyusb/src/tusb.c
    Vendor/tinyusb/src/common/tusb_fifo.c
    Vendor/tinyusb/src/device/usbd.c
    Vendor/tinyusb/src/device/usbd_control.c
    Vendor/tinyusb/src/class/cdc/cdc_device.c
    Vendor/tinyusb/src/portable/synopsys/dwc2/dcd_dwc2.c
    Vendor/tinyusb/src/portable/synopsys/dwc2/dwc2_common.c
)

# Add include paths
target_include_directories(${CMAKE_PROJECT_NAME} PRIVATE
    App/Inc
    Vendor/tinyusb/src
)

# Add project symbols (macros)
target_compile_definitions(${CMAKE_PROJECT_NAME} PRIVATE
    # Add user defined symbols
)

# Remove wrong libob.a library dependency when using cpp files
list(REMOVE_ITEM CMAKE_C_IMPLICIT_LINK_LIBRARIES ob)

# Add linked libraries
target_link_libraries(${CMAKE_PROJECT_NAME}
    stm32cubemx

    # Add user defined libraries
)
