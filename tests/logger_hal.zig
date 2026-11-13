//! Minimal HAL/RTOS double. Tasks are recorded, never scheduled; queues copy
//! pointers exactly like CMSIS. Unexpected queue blocking fails the test.
const std = @import("std");

pub const StaticQueue_t = struct { placeholder: usize };
pub const StaticTask_t = struct { placeholder: usize };
pub const osMessageQueueId_t = ?*Queue;
pub const osThreadId_t = ?*Thread;
pub const osMessageQueueAttr_t = struct {
    name: [*:0]const u8,
    cb_mem: *StaticQueue_t,
    cb_size: usize,
    mq_mem: *anyopaque,
    mq_size: usize,
};
pub const osThreadAttr_t = struct {
    name: [*:0]const u8,
    priority: u32,
    cb_mem: *StaticTask_t,
    cb_size: usize,
    stack_mem: *anyopaque,
    stack_size: usize,
};
const Queue = struct {
    items: [32]usize = undefined,
    count: usize = 0,
    capacity: usize = 0,
    alive: bool = false,
};
const Thread = struct {
    flags: u32 = 0,
    alive: bool = false,
    name: [*:0]const u8 = "?",
};
pub var current_thread: osThreadId_t = null;
pub var queues: [4]Queue = .{ .{}, .{}, .{}, .{} };
pub var threads: [2]Thread = .{ .{}, .{} };
pub var fail_queue_call: usize = 0;
pub var fail_thread_call: usize = 0;
pub var queue_calls: usize = 0;
pub var thread_calls: usize = 0;
pub var dma_tx_calls: usize = 0;
pub var abort_tx_calls: usize = 0;
pub var free_during_wait: usize = 0;
pub var free_during_abort: usize = 0;
pub var wait_result: u32 = 1;
pub var tx_status: i32 = HAL_OK;
pub var kernel_state: u32 = 0;
pub var registration_calls: usize = 0;
pub var fail_registration_call: usize = 0;
pub var in_irq = false;
pub var rx_dma_buffer: ?[]u8 = null;
pub var rx_start_calls: usize = 0;
pub var rx_start_failures: usize = 0;
pub var rx_abort_calls: usize = 0;

pub const osOK = 0;
pub const osKernelReady = 1;
pub const osKernelRunning = 2;
pub const osPriorityNormal = 24;
pub const osPriorityAboveNormal = 32;
pub const osFlagsWaitAny = 0;
pub const osFlagsError: u32 = 0x80000000;
pub const osWaitForever: u32 = 0xffffffff;
pub const HAL_OK = 0;
pub const HAL_UART_RXEVENT_HT = 1;
pub const HAL_UART_RXEVENT_IDLE = 2;
pub const HAL_UART_RXEVENT_TC = 0;
pub const HAL_UART_ERROR_DMA = 16;
pub const USE_HAL_UART_REGISTER_CALLBACKS = 1;
pub const HAL_UART_TX_COMPLETE_CB_ID = 1;
pub const HAL_UART_ERROR_CB_ID = 4;
const Callback = *const fn (?*UART_HandleTypeDef) callconv(.c) void;
const RxEventCallback = *const fn (?*UART_HandleTypeDef, u16) callconv(.c) void;
pub const UART_HandleTypeDef = struct {
    ErrorCode: u32 = 0,
    TxCpltCallback: ?Callback = defaultCallback,
    ErrorCallback: ?Callback = defaultCallback,
    RxEventCallback: ?RxEventCallback = defaultRxEventCallback,
};
pub fn defaultCallback(_: ?*UART_HandleTypeDef) callconv(.c) void {}
pub fn defaultRxEventCallback(_: ?*UART_HandleTypeDef, _: u16) callconv(.c) void {}
pub var huart1: UART_HandleTypeDef = .{};
pub var rx_event: u32 = HAL_UART_RXEVENT_IDLE;

pub fn HAL_UART_RegisterCallback(uart: *UART_HandleTypeDef, id: u32, callback: Callback) i32 {
    std.debug.assert(uart == &huart1);
    registration_calls += 1;
    if (registration_calls == fail_registration_call) return -1;
    switch (id) {
        HAL_UART_TX_COMPLETE_CB_ID => uart.TxCpltCallback = callback,
        HAL_UART_ERROR_CB_ID => uart.ErrorCallback = callback,
        else => unreachable,
    }
    return HAL_OK;
}
pub fn HAL_UART_UnRegisterCallback(uart: *UART_HandleTypeDef, id: u32) i32 {
    switch (id) {
        HAL_UART_TX_COMPLETE_CB_ID => uart.TxCpltCallback = defaultCallback,
        HAL_UART_ERROR_CB_ID => uart.ErrorCallback = defaultCallback,
        else => unreachable,
    }
    return HAL_OK;
}
pub fn HAL_UART_RegisterRxEventCallback(uart: *UART_HandleTypeDef, callback: RxEventCallback) i32 {
    std.debug.assert(uart == &huart1);
    registration_calls += 1;
    if (registration_calls == fail_registration_call) return -1;
    uart.RxEventCallback = callback;
    return HAL_OK;
}
pub fn HAL_UART_UnRegisterRxEventCallback(uart: *UART_HandleTypeDef) i32 {
    uart.RxEventCallback = defaultRxEventCallback;
    return HAL_OK;
}

pub fn osKernelGetState() u32 {
    return kernel_state;
}
pub fn osKernelGetTickFreq() u32 {
    return 1000;
}
pub fn HAL_GetTick() u32 {
    return 12345;
}
pub fn osMessageQueueNew(count: u32, size: usize, attrs: *const osMessageQueueAttr_t) osMessageQueueId_t {
    std.debug.assert(count <= 32 and size == @sizeOf(usize));
    std.debug.assert(attrs.cb_size == @sizeOf(StaticQueue_t) and attrs.mq_size == count * size);
    queue_calls += 1;
    if (queue_calls == fail_queue_call) return null;
    for (&queues) |*queue| {
        if (!queue.alive) {
            queue.* = .{ .alive = true, .capacity = count };
            return queue;
        }
    }
    unreachable;
}
pub fn osMessageQueueDelete(id: osMessageQueueId_t) i32 {
    id.?.alive = false;
    return osOK;
}
pub fn osMessageQueuePut(id: osMessageQueueId_t, data: ?*const anyopaque, _: u8, timeout: u32) i32 {
    std.debug.assert(timeout == 0);
    const queue = id.?;
    std.debug.assert(queue.alive);
    if (queue.count == queue.capacity) return -1;
    queue.items[queue.count] = @as(*const usize, @ptrCast(@alignCast(data.?))).*;
    queue.count += 1;
    return osOK;
}
pub fn osMessageQueueGet(id: osMessageQueueId_t, data: ?*anyopaque, _: ?*u8, timeout: u32) i32 {
    std.debug.assert(timeout == 0); // No task is scheduled in these tests.
    const queue = id.?;
    std.debug.assert(queue.alive);
    if (queue.count == 0) return -1;
    @as(*usize, @ptrCast(@alignCast(data.?))).* = queue.items[0];
    queue.count -= 1;
    std.mem.copyForwards(usize, queue.items[0..queue.count], queue.items[1..][0..queue.count]);
    return osOK;
}
pub fn osThreadNew(_: *const fn (?*anyopaque) callconv(.c) void, _: ?*anyopaque, attrs: *const osThreadAttr_t) osThreadId_t {
    std.debug.assert(@intFromPtr(attrs.stack_mem) % 8 == 0);
    std.debug.assert(attrs.stack_size >= 2048 and attrs.cb_size == @sizeOf(StaticTask_t));
    thread_calls += 1;
    if (thread_calls == fail_thread_call) return null;
    for (&threads) |*thread| {
        if (!thread.alive) {
            thread.* = .{ .alive = true, .name = attrs.name };
            return thread;
        }
    }
    unreachable;
}
pub fn osThreadGetId() osThreadId_t {
    return current_thread;
}
pub fn osThreadGetName(id: osThreadId_t) [*c]const u8 {
    return if (id) |thread| thread.name else null;
}
pub fn osThreadTerminate(id: osThreadId_t) i32 {
    id.?.alive = false;
    return osOK;
}
pub fn osThreadFlagsSet(id: osThreadId_t, flags: u32) u32 {
    id.?.flags |= flags;
    return id.?.flags;
}
pub fn osThreadFlagsClear(_: u32) u32 {
    return 0;
}
pub fn osThreadFlagsWait(_: u32, _: u32, _: u32) u32 {
    free_during_wait = queues[0].count;
    return wait_result;
}
pub fn osDelay(_: u32) i32 {
    unreachable;
}
pub fn HAL_UART_Transmit_DMA(_: *UART_HandleTypeDef, _: [*]const u8, _: u16) i32 {
    dma_tx_calls += 1;
    return tx_status;
}
pub fn HAL_UART_AbortTransmit(_: *UART_HandleTypeDef) i32 {
    abort_tx_calls += 1;
    free_during_abort = queues[0].count;
    return HAL_OK;
}
pub fn HAL_UART_AbortReceive(_: *UART_HandleTypeDef) i32 {
    std.debug.assert(!in_irq);
    rx_abort_calls += 1;
    rx_dma_buffer = null;
    return HAL_OK;
}
pub fn HAL_UARTEx_ReceiveToIdle_DMA(_: *UART_HandleTypeDef, buffer: [*]u8, size: u16) i32 {
    std.debug.assert(rx_dma_buffer == null);
    rx_start_calls += 1;
    if (rx_start_failures != 0) {
        rx_start_failures -= 1;
        return -1;
    }
    rx_dma_buffer = buffer[0..size];
    return HAL_OK;
}
pub fn HAL_UARTEx_GetRxEventType(_: *UART_HandleTypeDef) u32 {
    return rx_event;
}

/// Simulate DMA writing bytes and invoking the registered HAL callback in an ISR.
pub fn receive(bytes: []const u8, event: u32) void {
    std.debug.assert(!in_irq);
    const destination = rx_dma_buffer.?;
    @memcpy(destination[0..bytes.len], bytes);
    rx_event = event;
    if (event != HAL_UART_RXEVENT_HT) rx_dma_buffer = null;
    in_irq = true;
    defer in_irq = false;
    huart1.RxEventCallback.?(&huart1, @intCast(bytes.len));
}

pub fn receiveError(code: u32) void {
    std.debug.assert(!in_irq);
    rx_dma_buffer = null;
    huart1.ErrorCode = code;
    in_irq = true;
    defer in_irq = false;
    huart1.ErrorCallback.?(&huart1);
}
