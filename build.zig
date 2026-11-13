const std = @import("std");

pub fn build(b: *std.Build) void {
    const tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("App/Src/logger.zig"),
            .target = b.graph.host,
            .imports = &.{.{
                .name = "hal",
                .module = b.createModule(.{
                    .root_source_file = b.path("tests/logger_hal.zig"),
                    .target = b.graph.host,
                }),
            }},
        }),
    });
    b.step("test-logger", "Test inherited UART logger ownership and callbacks")
        .dependOn(&b.addRunArtifact(tests).step);

    const target = b.resolveTargetQuery(.{
        .cpu_arch = .thumb,
        .os_tag = .freestanding,
        .abi = .eabihf,
        .cpu_model = .{ .explicit = &std.Target.arm.cpu.cortex_m33 },
    });
    const optimize = b.standardOptimizeOption(.{});
    const hal = b.addTranslateC(.{
        .root_source_file = b.path("App/Src/zig.h"),
        .target = target,
        .optimize = optimize,
    });
    hal.defineCMacro("STM32U585xx", "1");
    hal.defineCMacro("USE_HAL_DRIVER", "1");
    for ([_][]const u8{
        "Core/Inc",
        "Drivers/STM32U5xx_HAL_Driver/Inc",
        "Drivers/CMSIS/Device/ST/STM32U5xx/Include",
        "Drivers/CMSIS/Include",
        "Middlewares/Third_Party/FreeRTOS/Source/CMSIS_RTOS_V2",
        "Middlewares/Third_Party/FreeRTOS/Source/include",
        "Middlewares/Third_Party/FreeRTOS/Source/portable/GCC/ARM_CM33_NTZ/non_secure",
        "Middlewares/Third_Party/CMSIS/RTOS2/Include",
    }) |path| hal.addIncludePath(b.path(path));
    const libc_include = b.option([]const u8, "libc-include", "ST Arm Clang C library headers") orelse
        "D:/usr/ST/STM32CubeCLT_1.21.0/st-arm-clang/lib/clang-runtimes/arm-none-eabi/include";
    hal.addSystemIncludePath(.{ .cwd_relative = libc_include });

    const split = b.addRunArtifact(b.addExecutable(.{
        .name = "split-hal",
        .root_module = b.createModule(.{
            .root_source_file = b.path("tools/split_hal.zig"),
            .target = b.graph.host,
            .optimize = .ReleaseFast,
        }),
    }));
    split.addFileArg(hal.getOutput());
    split.addFileArg(b.path("Drivers/CMSIS/Device/ST/STM32U5xx/Include/stm32u585xx.h"));
    const bindings = split.addOutputFileArg("cimport.zig");
    b.step("bindings", "Generate HAL/RTOS bindings with device macros under regs").dependOn(&split.step);
    const hal_module = b.createModule(.{
        .root_source_file = bindings,
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    const obj = b.addObject(.{
        .name = "zig-main",
        .root_module = b.createModule(.{
            .root_source_file = b.path("App/Src/main.zig"),
            .target = target,
            .optimize = optimize,
            .unwind_tables = .none,
            .imports = &.{.{ .name = "hal", .module = hal_module }},
        }),
    });
    obj.link_function_sections = true;
    obj.link_data_sections = true;
    b.getInstallStep().dependOn(&b.addInstallFile(obj.getEmittedBin(), "zig.o").step);
    b.step("check", "Compile the firmware Zig object").dependOn(&obj.step);
}
