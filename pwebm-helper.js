// Generated from mpv/src by bun run build:helper.
/*
MIT License

Copyright (c) 2023 4ndrs

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
"use strict";
// The CLI can be overridden. Only interpolate validated numbers into ASS.
var count = function (value) {
    return typeof value === "number" && isFinite(value) && value >= 1 && Math.floor(value) === value;
};
var parseStatus = function (status) {
    try {
        var _a = JSON.parse(status), stage = _a.stage, current = _a.current, total = _a.total, tries = _a.tries, percentage = _a.percentage;
        if (!count(current) || !count(total) || current > total)
            return { stage: "IDLE" };
        var progress = typeof percentage === "number" && isFinite(percentage)
            ? percentage : undefined;
        if (stage === "SINGLE-PASS")
            return { stage: stage, current: current, total: total, percentage: progress };
        if (count(tries)) {
            if (stage === "FIRST-PASS")
                return { stage: stage, current: current, total: total, tries: tries };
            if (stage === "SECOND-PASS")
                return { stage: stage, current: current, total: total, tries: tries, percentage: progress };
        }
    }
    catch (_b) {
        // A partial response must not break the next update.
    }
    return { stage: "IDLE" };
};
// This mpv JavaScript API isn't in @types/mpv-script. Never fall back to
// a window-wide button binding if the player doesn't support mouse areas.
var setMouseArea = mp.input_set_section_mouse_area;
var section = mp.get_script_name() + "_panel";
var margin = 20;
var frame;
var placement;
var grab;
var pointer = function () {
    var pos = mp.get_property_native("mouse-pos");
    if (!frame || !pos || !isFinite(pos.x) || !isFinite(pos.y))
        return;
    return { x: pos.x / frame.scaleX, y: pos.y / frame.scaleY };
};
var followPointer = function () {
    var pos = pointer();
    if (!pos || !grab || !frame || !placement || !lastStatus)
        return;
    // Store fractions of the available space, so placement survives resizing.
    var fraction = function (distance, travel, fallback) {
        return travel ? Math.max(0, Math.min(1, distance / travel)) : fallback;
    };
    placement = {
        x: fraction(pos.x - grab.x - margin, frame.travelX, placement.x),
        y: fraction(pos.y - grab.y - margin, frame.travelY, placement.y),
    };
    drawStatus(lastStatus);
};
var stopDragging = function () {
    if (grab)
        mp.unobserve_property(followPointer);
    grab = undefined;
};
var snapTimer;
var cancelSnap = function () {
    if (snapTimer !== undefined)
        clearTimeout(snapTimer);
    snapTimer = undefined;
};
var snapToEdges = function () {
    if (!options.statusSnap || !frame || !placement)
        return;
    var edge = function (fraction, travel) {
        var nearest = Math.round(fraction);
        return travel && Math.abs(nearest - fraction) * travel <= 24 ? nearest : fraction;
    };
    var from = placement;
    var x = edge(from.x, frame.travelX);
    var y = edge(from.y, frame.travelY);
    if (x === from.x && y === from.y)
        return;
    // A critically damped spring settles in about 160 ms without overshooting.
    var start = mp.get_time();
    var step = function () {
        snapTimer = undefined;
        if (!lastStatus || !frame)
            return;
        var t = (mp.get_time() - start) * 40;
        var remaining = t < 6.4 ? (1 + t) * Math.exp(-t) : 0;
        placement = { x: x + (from.x - x) * remaining, y: y + (from.y - y) * remaining };
        drawStatus(lastStatus);
        if (remaining && frame)
            snapTimer = setTimeout(step, 16);
    };
    snapTimer = setTimeout(step, 16);
};
var panelButton = function (event) {
    if (event.canceled) {
        stopDragging();
        return;
    }
    if (event.event === "down") {
        var pos = pointer();
        if (!pos || !frame || grab)
            return;
        cancelSnap();
        grab = { x: pos.x - frame.left, y: pos.y - frame.top };
        mp.observe_property("mouse-pos", "native", followPointer);
    }
    else if (event.event === "up" && grab) {
        followPointer();
        stopDragging();
        snapToEdges();
    }
};
var disablePanelInput = function () {
    cancelSnap();
    stopDragging();
    if (frame)
        mp.commandv("disable-section", section);
    frame = undefined;
};
var panelPosition = function (size, canvasWidth, canvasHeight, width, height) {
    var travelX = Math.max(0, canvasWidth - width - 2 * margin);
    var travelY = Math.max(0, canvasHeight - height - 2 * margin);
    placement !== null && placement !== void 0 ? placement : (placement = {
        x: /^(top|bottom)-left$/.test(options.statusPosition) ? 0 : 1,
        y: /^bottom-(left|right)$/.test(options.statusPosition) ? 1 : 0,
    });
    var left = margin + Math.round(placement.x * travelX);
    var top = margin + Math.round(placement.y * travelY);
    if (!(size === null || size === void 0 ? void 0 : size.width) || !size.height || !setMouseArea || !options.statusDraggable) {
        disablePanelInput();
        return { left: left, top: top };
    }
    var scaleX = size.width / canvasWidth;
    var scaleY = size.height / canvasHeight;
    if (!frame || frame.left !== left || frame.top !== top ||
        frame.scaleX !== scaleX || frame.scaleY !== scaleY ||
        frame.travelX !== travelX || frame.travelY !== travelY) {
        var enable = !frame;
        if (enable) {
            mp.commandv("define-section", section, "MBTN_LEFT script-binding " + mp.get_script_name() + "/drag-status\nMBTN_LEFT_DBL ignore", "force");
        }
        // Set the hit box before enabling. mpv handles window dragging everywhere else.
        setMouseArea(section, Math.round(left * scaleX), Math.round(top * scaleY), Math.round((left + width) * scaleX), Math.round((top + height) * scaleY));
        frame = { left: left, top: top, travelX: travelX, travelY: travelY, scaleX: scaleX, scaleY: scaleY };
        if (enable)
            mp.commandv("enable-section", section);
    }
    return { left: left, top: top };
};
// mpv renders each newline as a separate ASS event. Colors are BGR.
var overlay = mp.create_osd_overlay("ass-events");
var accentColor = function (rgb) { return /^[0-9a-f]{6}$/i.test(rgb)
    ? rgb.slice(4) + rgb.slice(2, 4) + rgb.slice(0, 2)
    : "C3E961"; };
var white = "FAF7F1";
var muted = "D1BFB0";
var roundedBox = function (w, h, radius) {
    var r = Math.min(radius, w / 2, h / 2);
    return [
        "m", r, 0, "l", w - r, 0, "b", w, 0, w, 0, w, r,
        "l", w, h - r, "b", w, h, w, h, w - r, h,
        "l", r, h, "b", 0, h, 0, h, 0, h - r,
        "l", 0, r, "b", 0, 0, 0, 0, r, 0,
    ].join(" ");
};
var drawStatus = function (status) {
    var size = mp.get_osd_size();
    var aspect = (size === null || size === void 0 ? void 0 : size.width) && size.height ? size.width / size.height : 16 / 9;
    var width = 270;
    var active = status.stage !== "IDLE";
    var percent = "percentage" in status && status.percentage !== undefined
        ? Math.max(0, Math.min(100, Math.round(status.percentage))) : undefined;
    var details = options.statusDetails && active;
    var body = percent === undefined ? 68 : 82;
    var height = body + (details ? 28 : 0);
    // Use a virtual canvas so text and drawings scale together, even in portrait.
    var scale = Math.max(0.5, Math.min(2, options.statusScale));
    var canvasHeight = Math.round(Math.max(720 / scale, (width + margin * 2) / aspect));
    var canvasWidth = Math.round(canvasHeight * aspect);
    var _a = panelPosition(size, canvasWidth, canvasHeight, width, height), left = _a.left, top = _a.top;
    var accent = accentColor(options.statusAccent);
    var opacity = Math.max(0, Math.min(100, options.statusOpacity));
    var alpha = ("0" + Math.round(255 * (1 - opacity / 100)).toString(16)).slice(-2);
    var lines = [];
    var at = function (x, y, color) {
        return "{\\pos(" + (left + x) + "," + (top + y) + ")\\bord0\\shad0\\1c&H" + color + "&";
    };
    var box = function (x, y, w, h, r, color, alpha) {
        if (alpha === void 0) { alpha = "00"; }
        return lines.push(at(x, y, color) + "\\an7\\alpha&H" + alpha + "&\\p1}" + roundedBox(w, h, r));
    };
    var text = function (x, y, label, font, color, right) {
        if (right === void 0) { right = false; }
        return lines.push(at(x, y, color) + "\\an" + (right ? 6 : 4) + "\\fnArial\\b1\\fs" + font + "}" + label);
    };
    box(0, 0, width, height, 12, "211A14", alpha);
    // Three signal bars next to the wordmark.
    box(16, 16, 3, 7, 1, accent);
    box(21, 12, 3, 15, 1, accent);
    box(26, 14, 3, 11, 1, accent);
    text(37, 20, "PWEBM", 15, accent);
    if (active)
        text(width - 16, 20, status.current + " / " + status.total, 16, muted, true);
    var pass = {
        "IDLE": "Waiting for encoder",
        "FIRST-PASS": "Pass 1 of 2",
        "SECOND-PASS": "Pass 2 of 2",
        "SINGLE-PASS": "Single pass",
    }[status.stage];
    text(16, 47, pass, 20, white);
    if (!details && "tries" in status && status.tries > 1)
        text(129, 47, "Try " + status.tries, 16, "79CDFF");
    if (percent !== undefined) {
        text(width - 16, 46, percent + "%", 24, white, true);
        var track = width - 32;
        box(16, 63, track, 5, 2.5, "51463A");
        if (percent > 0)
            box(16, 63, Math.round(track * percent / 100), 5, 2.5, accent);
    }
    if (details) {
        text(16, body + 6, (status.total - status.current) + " queued", 16, muted);
        if ("tries" in status) {
            text(width - 16, body + 6, "Attempt " + status.tries, 16, status.tries > 1 ? "79CDFF" : muted, true);
        }
    }
    var data = lines.join("\n");
    if (overlay.data === data && overlay.res_x === canvasWidth && overlay.res_y === canvasHeight)
        return;
    overlay.res_x = canvasWidth;
    overlay.res_y = canvasHeight;
    overlay.data = data;
    overlay.update();
};
var hideStatus = function () {
    disablePanelInput();
    if (!overlay.data)
        return;
    overlay.data = "";
    overlay.remove();
};
var cropboxIsSet = function (box) {
    return typeof box.h === "number" && typeof box.w === "number";
};
var isPureMPVData = function (value) {
    return value != null &&
        typeof value === "object" &&
        "cropbox" in value &&
        "timestamps" in value;
};
var fetchPureMPVData = function () {
    var path = "user-data/PureMPV";
    var data = mp.get_property_native(path);
    if (!isPureMPVData(data)) {
        throw new Error("Unable to retrieve PureMPV data");
    }
    return data;
};
var getTimestampString = function (_a) {
    var start = _a.start, end = _a.end;
    return "".concat(start ? "-ss " + start : "").concat(end ? (start ? " " : "") + "-to " + end : "");
};
var getCropboxString = function (cropbox) {
    return cropboxIsSet(cropbox)
        ? "-vf crop=".concat(cropbox.w, ":").concat(cropbox.h, ":").concat(cropbox.x, ":").concat(cropbox.y)
        : "";
};
var encode = function (params) {
    var _a, _b, _c;
    var path = mp.get_property("path");
    if (typeof path !== "string") {
        throw new Error("Unable to retrieve the path");
    }
    var purempv = fetchPureMPVData();
    var timestamps = getTimestampString(purempv.timestamps);
    var cropbox = getCropboxString(purempv.cropbox);
    var splitRegex = /(?:[^\s"]+|"[^"]*")/g; // spaces in quotes won't be split
    var paramsArray = (_a = params.match(splitRegex)) !== null && _a !== void 0 ? _a : [];
    paramsArray = paramsArray.map(function (param) { return param.replace(/"/g, ""); });
    var timestampsArray = (_b = timestamps.match(splitRegex)) !== null && _b !== void 0 ? _b : [];
    var cropboxArray = (_c = cropbox.match(splitRegex)) !== null && _c !== void 0 ? _c : [];
    var command = [options.executable];
    if (options.burnSubs) {
        command.push("-subs");
    }
    // Burned subtitles always use output seeking in the helper.
    if (options.inputSeeking && !options.burnSubs) {
        command.push.apply(command, timestampsArray);
        command.push("-i", path);
    }
    else {
        command.push("-i", path);
        command.push.apply(command, timestampsArray);
    }
    command.push.apply(command, cropboxArray);
    command.push.apply(command, paramsArray);
    print("Executing: ".concat(command.join(" ")));
    mp.command_native({
        name: "subprocess",
        args: command,
        detach: true,
    });
    if (options.showEncodingStatus) {
        registerStatusChecker();
    }
};
var toggleBurnSubs = function () {
    options.burnSubs = !options.burnSubs;
    mp.osd_message("Burn subtitles: ".concat(options.burnSubs ? "yes" : "no"));
};
var statusCheckerId;
var lastStatus;
var pending;
mp.observe_property("osd-dimensions", "native", function () {
    if (lastStatus)
        drawStatus(lastStatus);
});
// An older status query can finish after a new encode or toggle.
var generation = 0;
var registerStatusChecker = function () {
    generation++;
    if (statusCheckerId !== undefined) {
        return;
    }
    statusCheckerId = setInterval(pollStatus, 500);
};
var unregisterStatusChecker = function () {
    clearInterval(statusCheckerId);
    statusCheckerId = undefined;
    if (pending !== undefined)
        mp.abort_async_command(pending);
    hideStatus();
    lastStatus = undefined;
};
var pollStatus = function () {
    // mpv calls back even after an abort. Wait for that reply before polling again.
    if (pending !== undefined)
        return;
    var started = generation;
    var timeout = setTimeout(function () {
        if (statusCheckerId === undefined)
            return;
        if (started !== generation) {
            mp.abort_async_command(pending);
            return;
        }
        mp.osd_message("Encoding status unavailable");
        unregisterStatusChecker();
    }, 5000);
    pending = mp.command_native_async({
        name: "subprocess",
        args: [options.executable, "-status"],
        capture_stdout: true,
        capture_stderr: true,
        playback_only: false,
    }, function (ok, result) {
        clearTimeout(timeout);
        pending = undefined;
        if (started !== generation || statusCheckerId === undefined)
            return;
        var process = result;
        if (!ok || (process === null || process === void 0 ? void 0 : process.status) !== 0) {
            if (lastStatus) {
                var ended = ok && (process === null || process === void 0 ? void 0 : process.status) === 1;
                mp.osd_message(ended ? "Encoding queue ended" : "Encoding status unavailable", 3);
            }
            unregisterStatusChecker();
            return;
        }
        lastStatus = parseStatus(process.stdout);
        drawStatus(lastStatus);
    });
};
var options = {
    executable: "pwebm",
    params1: "",
    params2: "-c:v libx264 -crf 18",
    burnSubs: false,
    inputSeeking: false,
    showEncodingStatus: false,
    statusDetails: false,
    statusDraggable: true,
    statusSnap: true,
    statusPosition: "top-right",
    statusScale: 1,
    statusOpacity: 93,
    statusAccent: "61E9C3",
    // keybindings
    keybinding1: "ctrl+o",
    keybinding2: "ctrl+shift+o",
    burnSubsKeybinding: "ctrl+v",
    showEncodingStatusKeybinding: "ctrl+s",
    statusDetailsKeybinding: "ctrl+shift+s",
};
mp.options.read_options(options, "pwebm-helper");
if (options.showEncodingStatus) {
    // run the checker as soon as we open mpv
    // we want to show anything that is encoding when switching mpv windows
    registerStatusChecker();
}
mp.add_key_binding(options.burnSubsKeybinding, "burn-subtitles", toggleBurnSubs);
mp.add_key_binding(options.showEncodingStatusKeybinding, "show-encoding-status", function () {
    options.showEncodingStatus = !options.showEncodingStatus;
    mp.osd_message("Show encoding status: " + (options.showEncodingStatus ? "yes" : "no"));
    if (options.showEncodingStatus) {
        registerStatusChecker();
    }
    else {
        unregisterStatusChecker();
    }
});
mp.add_key_binding(undefined, "drag-status", panelButton, { complex: true });
mp.add_key_binding(options.statusDetailsKeybinding, "status-details", function () {
    options.statusDetails = !options.statusDetails;
    if (lastStatus) {
        drawStatus(lastStatus);
    }
    else {
        mp.osd_message(options.statusDetails ? "Detailed progress" : "Compact progress");
    }
});
mp.add_key_binding(options.keybinding1, "pwebm-encode1", function () {
    return encode(options.params1);
});
mp.add_key_binding(options.keybinding2, "pwebm-encode2", function () {
    return encode(options.params2);
});
