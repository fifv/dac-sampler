const std = @import("std");
const c = @import("hal");
const UartLogger = @import("logger.zig").UartLogger;

pub const panic = std.debug.FullPanic(UartLogger.panicFn);
pub const std_options: std.Options = .{
    .logFn = UartLogger.logFn,
    .log_level = .debug,
};

// Called with the kernel initialized, before the scheduler starts.
export fn initRtos() void {
    UartLogger.init(.{}) catch c.Error_Handler();
}

extern fn sampler_run() void;

// Runs on CubeMX's default task; USB has its own service task.
export fn appMain() void {
    std.log.info("dac-sampler: starting USB CDC and acquisition", .{});
    sampler_run();
}
