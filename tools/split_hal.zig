//! Keep device register macros out of the HAL/RTOS completion list.
//! Run after translate-c so all declarations still share the same C types and
//! extern variables. Register macros remain available through `c.regs.NAME`.
const std = @import("std");

pub fn main(init: std.process.Init) !void {
    const arena = init.arena.allocator();
    const args = try init.minimal.args.toSlice(arena);
    if (args.len != 4) return error.ExpectedTranslatedZigDeviceHeaderAndOutput;
    const cwd = std.Io.Dir.cwd();
    const translated = try cwd.readFileAlloc(init.io, args[1], arena, .unlimited);
    const header = try cwd.readFileAlloc(init.io, args[2], arena, .unlimited);

    var macros: std.StringHashMapUnmanaged(void) = .empty;
    var header_lines = std.mem.splitScalar(u8, header, '\n');
    while (header_lines.next()) |line| {
        var directive = std.mem.trimStart(u8, line, " \t\r");
        if (!std.mem.startsWith(u8, directive, "#")) continue;
        directive = std.mem.trimStart(u8, directive[1..], " \t");
        var tokens = std.mem.tokenizeAny(u8, directive, " \t\r(");
        if (!std.mem.eql(u8, tokens.next() orelse continue, "define")) continue;
        try macros.put(arena, tokens.next() orelse continue, {});
    }

    var output: std.ArrayList(u8) = .empty;
    var registers: std.ArrayList([]const u8) = .empty;
    var lines = std.mem.splitScalar(u8, translated, '\n');
    while (lines.next()) |line| {
        // translate-c emits top-level declarations at column zero. Only remove
        // visibility; their initializers and references must remain untouched.
        var move = false;
        if (std.mem.startsWith(u8, line, "pub ")) {
            var tokens = std.mem.tokenizeAny(u8, line[4..], " \t(:");
            var kind = tokens.next() orelse return error.InvalidDeclaration;
            if (std.mem.eql(u8, kind, "inline")) kind = tokens.next() orelse return error.InvalidDeclaration;
            if (std.mem.eql(u8, kind, "const") or std.mem.eql(u8, kind, "fn")) {
                const name = tokens.next() orelse return error.InvalidDeclaration;
                if (macros.contains(name)) {
                    try registers.append(arena, name);
                    move = true;
                }
            }
        }
        try output.appendSlice(arena, if (move) line[4..] else line);
        try output.append(arena, '\n');
    }
    if (registers.items.len == 0) return error.NoDeviceMacrosFound;

    try output.appendSlice(arena,
        \\const __register_bindings = @This();
        \\/// STM32 device addresses, register bits, and device-level macros.
        \\pub const regs = struct {
        \\
    );
    for (registers.items) |name| {
        try output.appendSlice(arena, try std.fmt.allocPrint(arena, "    pub const {s} = __register_bindings.{s};\n", .{ name, name }));
    }
    try output.appendSlice(arena, "};\n");
    try cwd.writeFile(init.io, .{ .sub_path = args[3], .data = output.items });
}
