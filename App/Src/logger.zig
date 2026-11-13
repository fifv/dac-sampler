const std = @import("std");
const c = @import("hal");

/// Owns USART1, its DMA channels, and the HAL callbacks below.
/// Initialize once after MX_USART1_UART_Init/osKernelInitialize and before osKernelStart.
/// CubeMX configures the USART1/DMA interrupts and supplies their IRQ handlers.
pub const UartLogger = struct {
    comptime {
        if (c.USE_HAL_UART_REGISTER_CALLBACKS != 1)
            @compileError("Enable USE_HAL_UART_REGISTER_CALLBACKS in CubeMX for UartLogger");
    }

    pub const message_size = 1024;
    pub const message_count = 32;
    pub const rx_buffer_size = 1024;
    pub const rx_buffer_count = 16;
    pub const tx_stack_size = 2048;
    pub const rx_stack_size = 4096;

    pub const Options = struct {
        /// Runs only in the RX task and may use blocking RTOS APIs.
        /// The task owns this buffer until the callback returns; copy the bytes
        /// if they must outlive this call. DMA continues using other buffers.
        /// Chunks end at UART idle or a full buffer, not necessarily a command boundary.
        /// If processing falls behind, newly received chunks are dropped and
        /// counted. Queued buffers and this callback's buffer stay untouched.
        on_receive: ?*const fn ([]const u8) void = null,
    };

    pub const InitError = error{ InvalidKernelState, QueueCreationFailed, TaskCreationFailed, CallbackRegistrationFailed };

    const tx_timeout_ms = 100;
    const transfer_done: u32 = 1;
    const transfer_error: u32 = 2;
    const time_color = "\x1b[90m";
    const task_color = "\x1b[0;33m";
    const reset_color = "\x1b[0m";
    const panic_style = "\x1b[41;97m";
    const truncation_suffix = " [truncated]\n";
    const ram_start = 0x2000_0000;
    const ram_end = 0x200c_0000;
    const flash_start = 0x0800_0000;
    const flash_end = 0x0820_0000;

    const Message = struct {
        bytes: [message_size]u8,
        len: u16,
    };
    const RxMessage = struct {
        bytes: [rx_buffer_size]u8,
        len: u16,
    };

    // Only pointers pass through queues. All payloads, queue storage, control
    // blocks, and task stacks live in static RAM, outside the FreeRTOS heap.
    fn PointerQueue(comptime T: type, comptime count: usize) type {
        return struct {
            const Self = @This();
            control: c.StaticQueue_t = undefined,
            storage: [count * @sizeOf(*T)]u8 align(4) = undefined,
            id: c.osMessageQueueId_t = null,

            fn create(self: *Self, name: [*:0]const u8) InitError!void {
                const attributes: c.osMessageQueueAttr_t = .{
                    .name = name,
                    .cb_mem = &self.control,
                    .cb_size = @sizeOf(c.StaticQueue_t),
                    .mq_mem = &self.storage,
                    .mq_size = @sizeOf(@TypeOf(self.storage)),
                };
                self.id = c.osMessageQueueNew(count, @sizeOf(*T), &attributes) orelse
                    return error.QueueCreationFailed;
            }

            fn destroy(self: *Self) void {
                _ = c.osMessageQueueDelete(self.id);
                self.id = null;
            }

            fn put(self: *Self, message: *T) bool {
                return c.osMessageQueuePut(self.id, @ptrCast(&message), 0, 0) == c.osOK;
            }

            fn get(self: *Self, timeout: u32) ?*T {
                var message: *T = undefined;
                if (c.osMessageQueueGet(self.id, @ptrCast(&message), null, timeout) != c.osOK) return null;
                return message;
            }
        };
    }

    var messages: [message_count]Message = undefined;
    var free_messages: PointerQueue(Message, message_count) = .{};
    var pending_messages: PointerQueue(Message, message_count) = .{};
    var free_rx: PointerQueue(RxMessage, rx_buffer_count) = .{};
    var pending_rx: PointerQueue(RxMessage, rx_buffer_count) = .{};
    var tx_control: c.StaticTask_t = undefined;
    var rx_control: c.StaticTask_t = undefined;
    var tx_stack: [tx_stack_size]u8 align(8) = undefined;
    var rx_stack: [rx_stack_size]u8 align(8) = undefined;
    var tx_thread: c.osThreadId_t = null;
    var rx_thread: c.osThreadId_t = null;
    var rx_messages: [rx_buffer_count]RxMessage = undefined;
    // One buffer always stays with DMA, even when all the others are queued
    // or owned by the application callback. Only the ISR rotates this pointer.
    var active_rx = std.atomic.Value(*RxMessage).init(&rx_messages[0]);
    var rx_restart = std.atomic.Value(bool).init(true);
    var rx_dropped = std.atomic.Value(u32).init(0);
    var ready = std.atomic.Value(bool).init(false);
    var dropped = std.atomic.Value(u32).init(0);
    var truncated_logs = std.atomic.Value(u32).init(0);
    var tx_errors = std.atomic.Value(u32).init(0);
    var rx_errors = std.atomic.Value(u32).init(0);
    var on_receive: ?*const fn ([]const u8) void = null;
    var panic_buffer: [1024]u8 = undefined;

    /// Calls must be serialized before scheduler startup. Repeated calls after
    /// successful initialization are harmless; the first options remain active.
    pub fn init(options: Options) InitError!void {
        if (ready.load(.acquire)) return;
        if (c.osKernelGetState() != c.osKernelReady) return error.InvalidKernelState;

        try free_messages.create("uart_free");
        errdefer free_messages.destroy();
        try pending_messages.create("uart_tx");
        errdefer pending_messages.destroy();
        for (&messages) |*message| {
            if (!free_messages.put(message)) return error.QueueCreationFailed;
        }
        try free_rx.create("uart_rx_free");
        errdefer free_rx.destroy();
        try pending_rx.create("uart_rx");
        errdefer pending_rx.destroy();
        for (rx_messages[1..]) |*message| {
            if (!free_rx.put(message)) return error.QueueCreationFailed;
        }

        // Register on this UART handle before either task can start DMA.
        // Roll back registrations if any later initialization step fails.
        if (c.HAL_UART_RegisterCallback(&c.huart1, c.HAL_UART_TX_COMPLETE_CB_ID, txCompleteCallback) != c.HAL_OK)
            return error.CallbackRegistrationFailed;
        errdefer _ = c.HAL_UART_UnRegisterCallback(&c.huart1, c.HAL_UART_TX_COMPLETE_CB_ID);
        if (c.HAL_UART_RegisterCallback(&c.huart1, c.HAL_UART_ERROR_CB_ID, uartErrorCallback) != c.HAL_OK)
            return error.CallbackRegistrationFailed;
        errdefer _ = c.HAL_UART_UnRegisterCallback(&c.huart1, c.HAL_UART_ERROR_CB_ID);
        if (c.HAL_UART_RegisterRxEventCallback(&c.huart1, rxEventCallback) != c.HAL_OK)
            return error.CallbackRegistrationFailed;
        errdefer _ = c.HAL_UART_UnRegisterRxEventCallback(&c.huart1);

        on_receive = options.on_receive;
        const tx_attributes: c.osThreadAttr_t = .{
            .name = "uart_tx",
            .priority = c.osPriorityNormal,
            .cb_mem = &tx_control,
            .cb_size = @sizeOf(c.StaticTask_t),
            .stack_mem = &tx_stack,
            .stack_size = tx_stack_size,
        };
        const rx_attributes: c.osThreadAttr_t = .{
            .name = "uart_rx",
            .priority = c.osPriorityAboveNormal,
            .cb_mem = &rx_control,
            .cb_size = @sizeOf(c.StaticTask_t),
            .stack_mem = &rx_stack,
            .stack_size = rx_stack_size,
        };
        tx_thread = c.osThreadNew(txTask, null, &tx_attributes) orelse return error.TaskCreationFailed;
        errdefer {
            _ = c.osThreadTerminate(tx_thread);
            tx_thread = null;
        }
        rx_thread = c.osThreadNew(rxTask, null, &rx_attributes) orelse return error.TaskCreationFailed;

        ready.store(true, .release);
    }

    pub fn statistics() struct { dropped_logs: u32, truncated_logs: u32, tx_failures: u32, rx_failures: u32, dropped_rx_chunks: u32 } {
        return .{
            .dropped_logs = dropped.load(.monotonic),
            .truncated_logs = truncated_logs.load(.monotonic),
            .tx_failures = tx_errors.load(.monotonic),
            .rx_failures = rx_errors.load(.monotonic),
            .dropped_rx_chunks = rx_dropped.load(.monotonic),
        };
    }

    fn txTask(_: ?*anyopaque) callconv(.c) void {
        const timeout_ticks: u32 = @intCast(@max(1, (@as(u64, c.osKernelGetTickFreq()) * tx_timeout_ms + 999) / 1000));
        while (true) {
            const message = pending_messages.get(c.osWaitForever) orelse continue;
            transmitMessage(message, timeout_ticks);
        }
    }

    fn transmitMessage(message: *Message, timeout_ticks: u32) void {
        defer _ = free_messages.put(message);
        _ = c.osThreadFlagsClear(transfer_done | transfer_error);
        if (c.HAL_UART_Transmit_DMA(&c.huart1, &message.bytes, message.len) == c.HAL_OK) {
            const flags = c.osThreadFlagsWait(transfer_done | transfer_error, c.osFlagsWaitAny, timeout_ticks);
            if ((flags & c.osFlagsError) == 0 and (flags & transfer_error) == 0) return;
        }
        // Never release DMA-owned storage until the transfer has stopped.
        _ = c.HAL_UART_AbortTransmit(&c.huart1);
        _ = tx_errors.fetchAdd(1, .monotonic);
    }

    fn requestRxRestart() void {
        rx_restart.store(true, .release);
        _ = rx_errors.fetchAdd(1, .monotonic);
        if (rx_thread) |thread| _ = c.osThreadFlagsSet(thread, transfer_error);
    }

    // Single, nonblocking start attempt; also used from the UART/DMA ISR.
    fn armReceive() bool {
        const message = active_rx.load(.acquire);
        if (c.HAL_UARTEx_ReceiveToIdle_DMA(&c.huart1, &message.bytes, rx_buffer_size) == c.HAL_OK) return true;
        requestRxRestart();
        return false;
    }

    // Initial startup and error recovery only. HAL abort/retry stays in task context.
    fn startReceive() void {
        while (true) {
            _ = c.HAL_UART_AbortReceive(&c.huart1);
            rx_restart.store(false, .release);
            if (armReceive()) return;
            _ = c.osDelay(1);
        }
    }

    fn processReceived(message: *RxMessage) void {
        defer _ = free_rx.put(message);
        if (on_receive) |handler| handler(message.bytes[0..message.len]);
    }

    fn rxTask(_: ?*anyopaque) callconv(.c) void {
        startReceive();
        while (true) {
            // Flags are only wakeups; the queue holds the retained chunks in order.
            _ = c.osThreadFlagsWait(transfer_done | transfer_error, c.osFlagsWaitAny, c.osWaitForever);
            if (rx_restart.load(.acquire)) startReceive();
            while (pending_rx.get(0)) |message| {
                processReceived(message);
                if (rx_restart.load(.acquire)) startReceive();
            }
        }
    }

    fn levelText(comptime level: std.log.Level) []const u8 {
        return switch (level) {
            .err => "[ERR]",
            .warn => "[WRN]",
            .info => "[INF]",
            .debug => "[DBG]",
        };
    }

    fn levelStyle(comptime level: std.log.Level) []const u8 {
        return switch (level) {
            .err => "\x1b[41m",
            .warn => "\x1b[43m",
            .info => "\x1b[46m",
            .debug => "\x1b[42m",
        };
    }

    fn taskName() []const u8 {
        if (comptime @import("builtin").cpu.arch == .thumb or @import("builtin").cpu.arch == .arm) {
            const ipsr = asm volatile ("mrs %[value], ipsr"
                : [value] "=r" (-> u32),
            );
            if (ipsr != 0) return "ISR";
        }
        // Before scheduling, the current TCB may already refer to a newly
        // created task even though that task has not run yet.
        if (c.osKernelGetState() <= c.osKernelReady) return "boot";
        const thread = c.osThreadGetId() orelse return "?";
        const name = c.osThreadGetName(thread);
        return if (name != null) std.mem.span(name) else "?";
    }

    /// Formats directly into a claimed static buffer, then enqueues its pointer.
    /// No waiting for locks, queue space, or DMA. Formatting still runs on the
    /// caller's stack; custom formatters must also be bounded and nonblocking.
    /// ISR callers must use a FreeRTOS-compatible IRQ priority (numerically >= 5).
    /// Before init or on exhaustion, drop the log. On format overflow, keep the
    /// prefix that fits and replace its tail with " [truncated]\n".
    pub fn logFn(
        comptime message_level: std.log.Level,
        comptime scope: @EnumLiteral(),
        comptime format: []const u8,
        args: anytype,
    ) void {
        _ = scope;

        if (!ready.load(.acquire)) {
            _ = dropped.fetchAdd(1, .monotonic);
            return;
        }
        const message = free_messages.get(0) orelse {
            _ = dropped.fetchAdd(1, .monotonic);
            return;
        };
        var queued = false;
        defer if (!queued) {
            _ = free_messages.put(message);
            _ = dropped.fetchAdd(1, .monotonic);
        };

        const tick = c.HAL_GetTick();
        var writer: std.Io.Writer = .fixed(&message.bytes);
        writer.print(
            "{s}[{d: >6}.{d:0>3}]{s} {s}{s}{s} {s}[{s}]{s} ",
            .{
                time_color,
                tick / 1000,
                tick % 1000,
                reset_color,
                levelStyle(message_level),
                levelText(message_level),
                reset_color,
                task_color,
                taskName(), // Capture the producer, before uart_tx consumes it.
                reset_color,
            },
        ) catch return;
        const was_truncated = blk: {
            writer.print(format, args) catch break :blk true;
            writer.writeAll("\n") catch break :blk true;
            break :blk false;
        };
        if (was_truncated) {
            // The fixed writer keeps bytes written before overflow. Make room
            // for the marker only on failure, retaining full capacity otherwise.
            writer.end = @min(writer.end, message_size - truncation_suffix.len);
            writer.writeAll(truncation_suffix) catch unreachable;
        }

        message.len = @intCast(writer.buffered().len);
        queued = pending_messages.put(message);
        if (queued and was_truncated) _ = truncated_logs.fetchAdd(1, .monotonic);
    }

    fn isStackAddress(addr: usize) bool {
        return addr >= ram_start and addr + @sizeOf(usize) <= ram_end and addr % @alignOf(usize) == 0;
    }

    fn isCodeAddress(addr: usize) bool {
        const pc = addr & ~@as(usize, 1);
        return pc >= flash_start and pc < flash_end;
    }

    fn callSiteAddress(return_addr: usize) usize {
        const pc = return_addr & ~@as(usize, 1);
        return pc -| 1;
    }

    fn writeFramePointerTrace(writer: *std.Io.Writer) void {
        var fp = @frameAddress();
        var frame_index: usize = 1;

        while (frame_index < 16 and isStackAddress(fp) and isStackAddress(fp + @sizeOf(usize))) : (frame_index += 1) {
            const next_fp: usize = @as(*const usize, @ptrFromInt(fp)).*;
            const return_addr: usize = @as(*const usize, @ptrFromInt(fp + @sizeOf(usize))).*;

            if (!isCodeAddress(return_addr)) break;
            writer.print("  #{d:0>2} 0x{x}\n", .{ frame_index, callSiteAddress(return_addr) }) catch return;

            if (next_fp <= fp or !isStackAddress(next_fp)) break;
            fp = next_fp;
        }
    }

    pub fn panicFn(message: []const u8, first_trace_addr: ?usize) noreturn {
        // Emergency output deliberately bypasses the queue. Keep other tasks
        // from starting another transfer while leaving HAL timeouts operational.
        if (c.osKernelGetState() == c.osKernelRunning) c.vTaskSuspendAll();
        _ = c.HAL_UART_AbortTransmit(&c.huart1);

        const tick = c.HAL_GetTick();
        var writer: std.Io.Writer = .fixed(&panic_buffer);
        writer.print(
            "{s}[{d: >6}.{d:0>3}]{s} {s}[Panic]{s} {s}[{s}]{s} {s}",
            .{
                time_color,
                tick / 1000,
                tick % 1000,
                reset_color,
                panic_style,
                reset_color,
                task_color,
                taskName(),
                reset_color,
                message,
            },
        ) catch {};

        writer.writeAll("\nstack trace: (you can inspect by `arm-none-eabi-addr2line -e path/to/.elf -f -C 0xXXX`)\n") catch {};
        if (first_trace_addr) |addr| {
            writer.print("  #00 0x{x}\n", .{callSiteAddress(addr)}) catch {};
        } else {
            writer.writeAll("  #00 <unknown>\n") catch {};
        }
        writeFramePointerTrace(&writer);

        _ = c.HAL_UART_Transmit(&c.huart1, panic_buffer[0..writer.buffered().len].ptr, @intCast(writer.buffered().len), 1000);

        while (true) {
            c.HAL_Delay(1000);
        }
    }
};

fn txCompleteCallback(uart: ?*c.UART_HandleTypeDef) callconv(.c) void {
    if (uart != &c.huart1) return;
    if (UartLogger.tx_thread) |thread| {
        _ = c.osThreadFlagsSet(thread, UartLogger.transfer_done);
    }
}

fn rxEventCallback(uart: ?*c.UART_HandleTypeDef, size: u16) callconv(.c) void {
    if (uart != &c.huart1) return;
    // Half-transfer is only a progress event: DMA still owns this buffer.
    if (c.HAL_UARTEx_GetRxEventType(&c.huart1) == c.HAL_UART_RXEVENT_HT) return;
    const logger = UartLogger;
    if (!logger.ready.load(.acquire) or logger.rx_restart.load(.acquire)) return;
    const completed = logger.active_rx.load(.acquire);
    var queued = false;
    if (size != 0) {
        if (logger.free_rx.get(0)) |next| {
            completed.len = @min(size, logger.rx_buffer_size);
            logger.active_rx.store(next, .release);
            queued = logger.pending_rx.put(completed);
            if (!queued) {
                logger.active_rx.store(completed, .release);
                _ = logger.free_rx.put(next);
            }
        }
        // With no spare (or if enqueue fails), drop the newest chunk and reuse
        // only the DMA-owned buffer. Preserve queued data in its original order.
        if (!queued) _ = logger.rx_dropped.fetchAdd(1, .monotonic);
    }
    _ = logger.armReceive();
    if (queued) {
        if (logger.rx_thread) |thread| _ = c.osThreadFlagsSet(thread, logger.transfer_done);
    }
}

fn uartErrorCallback(uart: ?*c.UART_HandleTypeDef) callconv(.c) void {
    if (uart != &c.huart1) return;
    if (!UartLogger.ready.load(.acquire)) return;
    UartLogger.requestRxRestart();
    // Parity/framing/overrun errors affect RX only. HAL's DMA error handler
    // stops both directions, so TX must release its buffer through abort too.
    if ((c.huart1.ErrorCode & c.HAL_UART_ERROR_DMA) != 0) {
        if (UartLogger.tx_thread) |thread| {
            _ = c.osThreadFlagsSet(thread, UartLogger.transfer_error);
        }
    }
}

// Run on the host with `zig build test-logger`; hal is tests/logger_hal.zig.
test "initialization rollback, nonblocking buffer ownership, and IRQ routing" {
    const testing = std.testing;
    const logger = UartLogger;

    logger.logFn(.info, .default, "before init", .{});
    try testing.expectEqual(1, logger.statistics().dropped_logs);
    try testing.expectError(error.InvalidKernelState, logger.init(.{}));
    c.kernel_state = c.osKernelReady;
    for (1..5) |queue_index| {
        c.fail_queue_call = c.queue_calls + queue_index;
        try testing.expectError(error.QueueCreationFailed, logger.init(.{}));
        for (c.queues) |queue| try testing.expect(!queue.alive);
    }
    for (1..4) |registration| {
        c.fail_registration_call = c.registration_calls + registration;
        try testing.expectError(error.CallbackRegistrationFailed, logger.init(.{}));
        try testing.expect(!logger.ready.load(.acquire));
        for (c.queues) |queue| try testing.expect(!queue.alive);
        try testing.expectEqual(0, c.thread_calls);
        try testing.expectEqual(c.defaultCallback, c.huart1.TxCpltCallback.?);
        try testing.expectEqual(c.defaultCallback, c.huart1.ErrorCallback.?);
        try testing.expectEqual(c.defaultRxEventCallback, c.huart1.RxEventCallback.?);
    }
    c.fail_thread_call = 2;
    try testing.expectError(error.TaskCreationFailed, logger.init(.{}));
    for (c.queues) |queue| try testing.expect(!queue.alive);
    try testing.expect(!c.threads[0].alive and !c.threads[1].alive);
    try testing.expectEqual(c.defaultCallback, c.huart1.TxCpltCallback.?);
    try testing.expectEqual(c.defaultCallback, c.huart1.ErrorCallback.?);
    try testing.expectEqual(c.defaultRxEventCallback, c.huart1.RxEventCallback.?);
    try logger.init(.{});
    try testing.expectEqual(txCompleteCallback, c.huart1.TxCpltCallback.?);
    try testing.expectEqual(uartErrorCallback, c.huart1.ErrorCallback.?);
    try testing.expectEqual(rxEventCallback, c.huart1.RxEventCallback.?);
    const thread_calls = c.thread_calls;
    const registration_calls = c.registration_calls;
    try logger.init(.{});
    try testing.expectEqual(thread_calls, c.thread_calls);
    try testing.expectEqual(registration_calls, c.registration_calls);

    logger.logFn(.info, .default, "first {d}", .{42});
    const first = logger.pending_messages.get(0).?;
    try testing.expect(std.mem.endsWith(u8, first.bytes[0..first.len], "first 42\n"));
    // Hold the first buffer as if DMA owns it while other producers fill the pool.
    for (0..logger.message_count - 1) |i| logger.logFn(.debug, .default, "next {d}", .{i});
    logger.logFn(.err, .default, "queue full", .{});
    try testing.expectEqual(2, logger.statistics().dropped_logs);
    try testing.expectEqual(0, c.dma_tx_calls);
    try testing.expect(std.mem.endsWith(u8, first.bytes[0..first.len], "first 42\n"));
    try testing.expect(logger.free_messages.put(first));
    while (logger.pending_messages.get(0)) |message| {
        try testing.expect(message != first);
        try testing.expect(logger.free_messages.put(message));
    }
    // Compute the available payload after timestamp, colors, and "Got ".
    logger.logFn(.info, .default, "Got {s}", .{""});
    const empty = logger.pending_messages.get(0).?;
    const prefix_len = empty.len - 1;
    try testing.expect(std.mem.endsWith(u8, empty.bytes[0..empty.len], "Got \n"));
    try testing.expect(logger.free_messages.put(empty));
    const payload = "x" ** 10_000;
    const fits = logger.message_size - prefix_len - 1;
    // Exact fit, newline-only overflow, payload overflow, and a very large string.
    for ([_]usize{ fits, fits + 1, fits + 2, payload.len }) |length| {
        logger.logFn(.info, .default, "Got {s}", .{payload[0..length]});
        const message = logger.pending_messages.get(0).?;
        try testing.expectEqual(logger.message_size, message.len);
        const suffix = if (length == fits) "\n" else logger.truncation_suffix;
        try testing.expect(std.mem.endsWith(u8, message.bytes[0..message.len], suffix));
        try testing.expect(std.mem.endsWith(u8, message.bytes[0..prefix_len], "Got "));
        for (message.bytes[prefix_len .. message.len - suffix.len]) |byte| {
            try testing.expectEqual(@as(u8, 'x'), byte);
        }
        try testing.expect(logger.free_messages.put(message));
    }
    try testing.expectEqual(2, logger.statistics().dropped_logs);
    try testing.expectEqual(3, logger.statistics().truncated_logs);
    try testing.expectEqual(logger.message_count, c.queues[0].count);
    logger.logFn(.warn, .default, "after overflow", .{});
    const after = logger.pending_messages.get(0).?;
    try testing.expect(std.mem.endsWith(u8, after.bytes[0..after.len], "after overflow\n"));
    try testing.expect(logger.free_messages.put(after));

    // Exercise the TX worker's ownership/recovery path without a scheduler.
    const outcomes = [_]u32{ logger.transfer_done, c.osFlagsError, logger.transfer_error };
    for (outcomes) |outcome| {
        logger.logFn(.info, .default, "DMA test", .{});
        c.wait_result = outcome;
        logger.transmitMessage(logger.pending_messages.get(0).?, 100);
        try testing.expectEqual(logger.message_count - 1, c.free_during_wait);
        try testing.expectEqual(logger.message_count, c.queues[0].count);
    }
    try testing.expectEqual(2, c.abort_tx_calls);
    try testing.expectEqual(logger.message_count - 1, c.free_during_abort);
    c.tx_status = -1;
    logger.logFn(.info, .default, "DMA start failure", .{});
    logger.transmitMessage(logger.pending_messages.get(0).?, 100);
    try testing.expectEqual(3, logger.statistics().tx_failures);
    try testing.expectEqual(3, c.abort_tx_calls);
    try testing.expectEqual(logger.message_count, c.queues[0].count);

    // Simulate a slow task callback while interrupts fill and overflow the queue.
    const RxHandler = struct {
        var calls: usize = 0;
        var flood = true;
        fn handle(bytes: []const u8) void {
            std.debug.assert(!c.in_irq);
            calls += 1;
            if (flood) {
                flood = false;
                std.debug.assert(std.mem.eql(u8, bytes, "held"));
                for (1..UartLogger.rx_buffer_count * 2 + 1) |i| {
                    const packet = [_]u8{@intCast(i)} ** UartLogger.rx_buffer_size;
                    c.receive(&packet, c.HAL_UART_RXEVENT_TC);
                }
                // Every IRQ may reuse queued storage, but never this task's buffer.
                std.debug.assert(std.mem.eql(u8, bytes, "held"));
            }
        }
    };
    logger.on_receive = RxHandler.handle;
    logger.startReceive();
    const start_calls = c.rx_start_calls;
    c.receive("half", c.HAL_UART_RXEVENT_HT);
    try testing.expectEqual(0, c.threads[1].flags);
    try testing.expectEqual(start_calls, c.rx_start_calls);
    try testing.expect(logger.pending_rx.get(0) == null);
    c.receive("held", c.HAL_UART_RXEVENT_IDLE);
    try testing.expectEqual(0, RxHandler.calls);
    try testing.expectEqual(start_calls + 1, c.rx_start_calls);
    try testing.expectEqual(logger.transfer_done, c.threads[1].flags);
    logger.processReceived(logger.pending_rx.get(0).?);
    const received = logger.rx_buffer_count * 2;
    const retained = logger.rx_buffer_count - 2; // DMA and the blocked callback own one each.
    try testing.expectEqual(received - retained, logger.statistics().dropped_rx_chunks);
    try testing.expectEqual(1, RxHandler.calls);
    // Overflow keeps the earliest accepted chunks, in FIFO order.
    for (1..retained + 1) |expected| {
        const message = logger.pending_rx.get(0).?;
        try testing.expectEqual(logger.rx_buffer_size, message.len);
        try testing.expectEqual(expected, message.bytes[0]);
        try testing.expectEqual(expected, message.bytes[message.len - 1]);
        logger.processReceived(message);
    }
    try testing.expect(logger.pending_rx.get(0) == null);
    try testing.expectEqual(retained + 1, RxHandler.calls);
    try testing.expectEqual(logger.rx_buffer_count - 1, c.queues[2].count);

    // Failed ISR rearm preserves the queued data and defers abort/retry to the task.
    c.rx_start_failures = 1;
    c.receive("rearm failure", c.HAL_UART_RXEVENT_IDLE);
    try testing.expect(logger.rx_restart.load(.acquire));
    const preserved = logger.pending_rx.get(0).?;
    try testing.expectEqualStrings("rearm failure", preserved.bytes[0..preserved.len]);
    logger.startReceive();
    logger.processReceived(preserved);
    try testing.expect(!logger.rx_restart.load(.acquire));
    try testing.expect(c.rx_dma_buffer != null);
    c.receiveError(0);
    try testing.expectEqual(0, c.threads[0].flags); // RX error leaves TX alone.
    logger.startReceive();
    c.receiveError(c.HAL_UART_ERROR_DMA);
    try testing.expectEqual(logger.transfer_error, c.threads[0].flags);
    logger.startReceive();
    try testing.expectEqual(3, logger.statistics().rx_failures);
    try testing.expectEqual(4, c.rx_abort_calls); // startup plus three task-context recoveries
    c.threads[0].flags = 0;
    var other_uart: c.UART_HandleTypeDef = .{};
    c.huart1.TxCpltCallback.?(&other_uart);
    try testing.expectEqual(0, c.threads[0].flags);
    c.huart1.TxCpltCallback.?(&c.huart1);
    try testing.expectEqual(logger.transfer_done, c.threads[0].flags);
}
