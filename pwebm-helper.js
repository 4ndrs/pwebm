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
var roundedBox = function (w, h, radius, circular) {
    if (circular === void 0) { circular = false; }
    var r = Math.min(radius, w / 2, h / 2);
    // Circular caps use the cubic approximation of a quarter circle.
    // Keep the queue's original corner profile and p1 coordinates.
    var d = circular ? r * 0.447715 : 0;
    var path = [
        "m", r, 0, "l", w - r, 0, "b", w - d, 0, w, d, w, r,
        "l", w, h - r, "b", w, h - d, w - d, h, w - r, h,
        "l", r, h, "b", d, h, 0, h - d, 0, h - r,
        "l", 0, r, "b", 0, d, d, 0, r, 0,
    ];
    if (!circular)
        return path.join(" ");
    // ASS p4 paths use eighths of a unit. Round ties to even as in the artwork.
    return path.map(function (n) {
        if (typeof n === "string")
            return n;
        var units = n * 8;
        return units % 2 === 0.5 ? Math.floor(units) : Math.round(units);
    }).join(" ");
};
// One ASS unit is one logical screen pixel unless the overlay would not fit.
var displayScale = 1;
var overlayCanvas = function (size, minWidth, minHeight, scale) {
    if (scale === void 0) { scale = 1; }
    var width = (size === null || size === void 0 ? void 0 : size.width) || 1280;
    var height = (size === null || size === void 0 ? void 0 : size.height) || 720;
    var unitsPerPixel = Math.max(1 / (displayScale * scale), minWidth / width, minHeight / height);
    return {
        width: Math.round(width * unitsPerPixel),
        height: Math.round(height * unitsPerPixel),
    };
};
var panelBounds;
var drawStatus = function (status) {
    if (manager)
        return;
    var size = mp.get_osd_size();
    var width = 270;
    var active = status.stage !== "IDLE";
    var percent = "percentage" in status && status.percentage !== undefined
        ? Math.max(0, Math.min(100, Math.round(status.percentage))) : undefined;
    var details = options.statusDetails && active;
    var body = percent === undefined ? 68 : 82;
    var height = body + (details ? 28 : 0);
    var scale = Math.max(0.5, Math.min(2, options.statusScale));
    var _a = overlayCanvas(size, width + margin * 2, height + margin * 2, scale), canvasWidth = _a.width, canvasHeight = _a.height;
    var _b = panelPosition(size, canvasWidth, canvasHeight, width, height), left = _b.left, top = _b.top;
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
    // Normalized bounds also cover fixed panels and players without mouse areas.
    panelBounds = {
        left: left / canvasWidth, right: (left + width) / canvasWidth,
        top: top / canvasHeight, bottom: (top + height) / canvasHeight,
    };
    redrawFeedback === null || redrawFeedback === void 0 ? void 0 : redrawFeedback();
};
var hideStatus = function () {
    disablePanelInput();
    if (!overlay.data)
        return;
    overlay.data = "";
    overlay.remove();
    panelBounds = undefined;
    redrawFeedback === null || redrawFeedback === void 0 ? void 0 : redrawFeedback();
};
var capsule = mp.create_osd_overlay("ass-events");
var ink = "211A14";
var redrawFeedback;
var feedbackTimer;
var hiddenOffset = -94;
var feedbackOffset = hiddenOffset;
var showFeedback = function (title, value) {
    var chip = { On: 54, Off: 54, Ended: 84, Unavailable: 138, Detailed: 108, Compact: 108 }[value];
    var width = { "Burn subtitles": 239, "Encoding status": 263, "Encoding queue": 263, Progress: 180 }[title] + chip;
    var color = value === "Off" ? muted : value === "Unavailable" ? "79CDFF" : accentColor(options.statusAccent);
    // Build the paths once. Only event positions change during the animation.
    var lines = [];
    var add = function (x, y, fill, tags) {
        return lines.push({ x: x, y: y, body: "\\bord0\\shad0\\1c&H" + fill + "&" + tags });
    };
    var box = function (x, y, w, h, r, fill, alpha, blur) {
        if (alpha === void 0) { alpha = "00"; }
        if (blur === void 0) { blur = 0; }
        return add(x, y, fill, "\\an7\\alpha&H" + alpha + "&\\blur" + blur + "\\p4}" +
            roundedBox(w, h, r, true));
    };
    box(2, 5, width - 4, 56, 28, "150D06", "94", 10);
    box(0, 0, width, 56, 28, ink, "0C");
    // Icon coordinates are relative to the center of a 32-unit square.
    var k = 30 / 32;
    var mark = function (x, y, w, h, r, fill) {
        if (fill === void 0) { fill = color; }
        return box(34 + x * k, 28 + y * k, w * k, h * k, r * k, fill);
    };
    if (title === "Burn subtitles") {
        mark(-15, -11.5, 30, 23, 4);
        mark(-11, -2.5, 6, 2.7, 0.95, ink);
        mark(-3, -2.5, 14, 2.7, 0.95, ink);
        mark(-11, 3, 13, 2.7, 0.95, ink);
        mark(4, 3, 7, 2.7, 0.95, ink);
    }
    else if (value === "Ended") {
        for (var _i = 0, _a = [-9, 0, 9]; _i < _a.length; _i++) {
            var y = _a[_i];
            mark(-14, y - 1.6, 3.2, 3.2, 1.6);
            mark(-7, y - 1.6, y === 9 ? 13 : 21, 3.2, 1.6);
        }
    }
    else if (value === "Unavailable") {
        mark(-14, -14, 28, 28, 14);
        // Stem and round end caps.
        add(0, 0, ink, "\\an7\\alpha&H00&\\blur0\\p4}m 284 172 l 284 232 260 232 260 172");
        mark(-1.6, -8.6, 3.2, 3.2, 1.6, ink);
        mark(-1.6, -0.6, 3.2, 3.2, 1.6, ink);
        mark(-1.8, 4.7, 3.6, 3.6, 1.8, ink);
    }
    else {
        mark(-11, -6, 5, 12, 2);
        mark(-2, -13, 5, 26, 2);
        mark(7, -9, 5, 18, 2);
    }
    add(61, 28, white, "\\an4\\fnArial\\b1\\fs25\\fsp0}" + title);
    box(width - chip - 10, 10, chip, 36, 18, color);
    add(width - chip / 2 - 10, 28, ink, "\\an5\\fnArial\\b1\\fs21\\fsp0}" + value);
    // A new setting can arrive while the previous capsule is still moving.
    var from = feedbackOffset;
    var travel = 0.32;
    var rise = from < 0 ? travel : 0;
    var bounce = from < 0 ? Math.min(5, -from / 10) : from;
    var settle = 0.16;
    if (feedbackTimer !== undefined)
        clearTimeout(feedbackTimer);
    redrawFeedback = function () {
        var size = mp.get_osd_size();
        // Include the shadow and spring overshoot when reserving space.
        var clearance = 104;
        var _a = overlayCanvas(size, width + margin * 2, clearance), canvas = _a.width, height = _a.height;
        var top = 28;
        var clip = "";
        var halfSpan = (width / 2 + 12) / canvas;
        if (panelBounds && panelBounds.top * height < clearance &&
            panelBounds.right > 0.5 - halfSpan && panelBounds.left < 0.5 + halfSpan) {
            // If neither side fits, shrink just the capsule into the larger gap.
            var above = panelBounds.top;
            var below = 1 - panelBounds.bottom;
            if (Math.max(above, below) * height < clearance) {
                var fit = overlayCanvas(size, width + margin * 2, clearance / Math.max(above, below));
                canvas = fit.width;
                height = fit.height;
            }
            if (below >= above) {
                var edge = Math.ceil(panelBounds.bottom * height);
                top = edge + margin;
                clip = "\\clip(0," + edge + "," + canvas + "," + height + ")";
            }
        }
        var left = (canvas - width) / 2;
        top += feedbackOffset;
        var data = lines.map(function (line) {
            return "{\\pos(" + (left + line.x) + "," + (top + line.y) + ")" + clip + line.body;
        }).join("\n");
        if (data === capsule.data && capsule.res_x === canvas && capsule.res_y === height)
            return;
        capsule.res_x = canvas;
        capsule.res_y = height;
        capsule.data = data;
        capsule.update();
    };
    var start = mp.get_time();
    var step = function () {
        var elapsed = mp.get_time() - start;
        if (elapsed >= 2) {
            feedbackTimer = undefined;
            redrawFeedback = undefined;
            capsule.data = "";
            feedbackOffset = hiddenOffset;
            // Clear all events, but keep the libass font cache for the next shortcut.
            capsule.update();
            return;
        }
        var offset = 0;
        var delay = 2 - elapsed;
        if (options.feedbackMotion) {
            // mpv normally presents overlays with video frames. Spread the travel
            // over several frames even at 24 fps, with a small spring at the end.
            if (elapsed < rise) {
                offset = from + (bounce - from) * Math.sin(elapsed / rise * Math.PI / 2);
                delay = 0.016;
            }
            else if (bounce && elapsed < rise + settle) {
                offset = bounce * (1 + Math.cos((elapsed - rise) / settle * Math.PI)) / 2;
                delay = 0.016;
            }
            else if (elapsed < 2 - travel) {
                delay = 2 - travel - elapsed;
            }
            else {
                offset = hiddenOffset * (1 - Math.sin((2 - elapsed) / travel * Math.PI / 2));
                delay = 0.016;
            }
        }
        feedbackOffset = Math.round(offset);
        redrawFeedback === null || redrawFeedback === void 0 ? void 0 : redrawFeedback();
        feedbackTimer = setTimeout(step, Math.ceil(delay * 1000));
    };
    step();
};
// load-script gives the .run client its own anonymous mpv IPC connection.
// Address messages by client ID so replies from an old monitor cannot win.
var bridgeId;
var discovery;
var bridgeTimeout;
var bridgeGeneration = 0;
var recheckOnEnd = false;
var stopBridge = function () {
    bridgeGeneration++;
    recheckOnEnd = false;
    clearTimeout(bridgeTimeout);
    if (discovery !== undefined)
        mp.abort_async_command(discovery);
    discovery = undefined;
    if (bridgeId)
        mp.commandv("script-message-to", "@" + bridgeId, "stop");
    bridgeId = undefined;
};
var fallbackToPolling = function () {
    stopBridge();
    statusCheckerId = setInterval(pollStatus, 500);
};
var startBridge = function () {
    var started = ++bridgeGeneration;
    bridgeTimeout = setTimeout(fallbackToPolling, 5000);
    discovery = mp.command_native_async({
        name: "subprocess",
        args: [options.executable, "--mpv-bridge"],
        capture_stdout: true,
        capture_stderr: true,
        playback_only: false,
    }, function (ok, result) {
        if (started !== bridgeGeneration)
            return;
        discovery = undefined;
        var process = result;
        var path = ok && (process === null || process === void 0 ? void 0 : process.status) === 0 && process.stdout.trim();
        if (!path || !/^\/[^\r\n]*\/pwebm-bridge\.run$/.test(path))
            return fallbackToPolling();
        var client = mp.command_native(["load-script", path]);
        if (!(client === null || client === void 0 ? void 0 : client.client_id))
            return fallbackToPolling();
        bridgeId = String(client.client_id);
        mp.commandv("script-message-to", "@" + bridgeId, "subscribe", mp.get_script_name(), bridgeId);
    });
};
var receiveStatus = function (id, event, line) {
    if (!bridgeId || bridgeId !== id)
        return;
    if (event === "ended") {
        if (recheckOnEnd) {
            stopBridge();
            startBridge();
            return;
        }
        var monitored = !!lastStatus;
        unregisterStatusChecker();
        if (monitored)
            showFeedback("Encoding queue", "Ended");
        return;
    }
    if (event === "fallback")
        return fallbackToPolling();
    if (event === "snapshot" && typeof line === "string") {
        var next = parseStatus(line);
        if (next.stage !== "IDLE" && lastStatus && lastStatus.stage !== "IDLE" &&
            next.total > lastStatus.total)
            recheckOnEnd = false;
        lastStatus = next;
        drawStatus(lastStatus);
    }
    else if (event !== "alive")
        return;
    // A quiet queue can be paused or analyzing a first pass for a long time.
    clearTimeout(bridgeTimeout);
    bridgeTimeout = setTimeout(fallbackToPolling, 30000);
};
function readQueue(stdout) {
    try {
        var view = JSON.parse(stdout);
        if (typeof view.session === "string" && view.session &&
            typeof view.paused === "boolean" && Array.isArray(view.requests) &&
            view.requests.every(function (row) { return row && typeof row.label === "string" &&
                typeof row.active === "boolean" && count(row.id) &&
                Array.isArray(row.ranges) && row.ranges.length <= 2 &&
                row.ranges.every(function (range) { return typeof range === "string"; }); }))
            return view;
    }
    catch (_a) {
        // Older CLIs may print usage instead of JSON.
    }
}
var queueText = function (text) { return text.replace(/[{}\\\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " "); };
// mpv's ES5 engine indexes UTF-16 units. Budget a full em per glyph.
function shortName(label) {
    var glyphs = queueText(label).match(/[\ud800-\udbff][\udc00-\udfff]|./g) || [];
    return glyphs.length <= 18 ? glyphs.join("") :
        glyphs.slice(0, 12).join("") + "…" + glyphs.slice(-5).join("");
}
var manager;
function openManager() {
    var panel = mp.create_osd_overlay("ass-events");
    var view;
    var notice = "Loading…";
    var timer;
    var pending;
    var selected;
    var busy = false;
    var confirming = false;
    var firstSnapshot = true;
    function move(delta) {
        if (!view || busy)
            return;
        confirming = false;
        notice = "";
        var rows = view.requests;
        var index = selected ? rows.indexOf(selected) + delta : 0;
        selected = rows[Math.max(0, Math.min(rows.length - 1, index))];
        draw();
    }
    function send() {
        var _a = [];
        for (var _i = 0; _i < arguments.length; _i++) {
            _a[_i] = arguments[_i];
        }
        var action = _a[0], row = _a[1];
        if (!view || busy)
            return;
        confirming = false;
        busy = true;
        var command = JSON.stringify({ session: view.session, action: action, id: row === null || row === void 0 ? void 0 : row.id, active: row === null || row === void 0 ? void 0 : row.active });
        // Supersede a read immediately. A confirmed action owns its own timeout.
        if (pending !== undefined)
            mp.abort_async_command(pending);
        refresh(command);
        draw();
    }
    var keys = {
        ESC: close,
        UP: function () { return move(-1); },
        DOWN: function () { return move(1); },
        ENTER: function () {
            if (selected && confirming)
                send("--cancel", selected);
            else if (selected && !selected.active)
                send("--prioritize", selected);
        },
        x: function () {
            if (!selected || busy)
                return;
            confirming = !confirming;
            draw();
        },
        p: function () { return send((view === null || view === void 0 ? void 0 : view.paused) ? "--resume-queue" : "--pause-queue"); },
    };
    function draw() {
        var rows = (view === null || view === void 0 ? void 0 : view.requests) || [];
        var width = 490;
        var ranges = (selected === null || selected === void 0 ? void 0 : selected.ranges) || [];
        var height = 114 + ranges.length * 19 + 30 * Math.min(7, rows.length);
        var canvas = overlayCanvas(mp.get_osd_size(), width + 40, height + 126, Math.max(0.5, Math.min(2, options.statusScale)));
        panel.res_x = canvas.width;
        panel.res_y = canvas.height;
        var left = Math.round((canvas.width - width) / 2);
        // Keep room for the feedback capsule even with seven rows on a small player.
        var top = Math.max(106, Math.round((canvas.height - height) / 2));
        panelBounds = {
            left: left / canvas.width, right: (left + width) / canvas.width,
            top: top / canvas.height, bottom: (top + height) / canvas.height,
        };
        redrawFeedback === null || redrawFeedback === void 0 ? void 0 : redrawFeedback();
        var accent = accentColor(options.statusAccent);
        var lines = [];
        var at = function (x, y, color) {
            return "{\\pos(" + (left + x) + "," + (top + y) + ")\\bord0\\shad0\\1c&H" + color + "&";
        };
        var text = function (x, y, label, color, size) {
            if (color === void 0) { color = white; }
            if (size === void 0) { size = 16; }
            return lines.push(at(x, y, color) + "\\an4\\q2\\fnArial\\b1\\fs" + size + "}" + label);
        };
        lines.push(at(0, 0, "211A14") + "\\an7\\p1}" + roundedBox(width, height, 14));
        text(18, 22, "PWEBM   /   QUEUE", accent);
        if (rows.length > 7)
            text(208, 22, (selected ? rows.indexOf(selected) + 1 : "–") + " / " + rows.length, muted, 14);
        text(320, 22, view ? (view.paused ? "Dispatch paused" : "Dispatch running") : "", muted);
        var first = Math.max(0, selected ? rows.indexOf(selected) - 6 : 0);
        rows.slice(first, first + 7).forEach(function (row, i) {
            var y = 55 + i * 30;
            if (selected === row)
                lines.push(at(9, y - 14, "463A2C") + "\\an7\\p1}" + roundedBox(width - 18, 28, 8));
            text(18, y, "#" + row.id, accent);
            text(78, y, row.active ? "Encoding" : "Waiting", muted, 14);
            text(160, y, shortName(row.label));
        });
        ranges.forEach(function (range, i) {
            text(18, height - 49 - 19 * (ranges.length - i), queueText(range), white, 14);
        });
        var prompt = confirming && selected
            ? "Cancel #" + selected.id + "?   Enter to confirm   ·   X to keep"
            : notice || "Pausing lets the current encode finish";
        text(18, height - 46, busy ? "Updating…" : prompt, accent, 15);
        text(18, height - 20, confirming ? "Esc  Close without cancelling"
            : "↑ ↓  Select   Enter  Prioritize   P  Pause / resume   X  Cancel   Esc  Close", muted, 14);
        panel.data = lines.join("\n");
        panel.update();
    }
    function close() {
        manager = undefined;
        if (!busy) {
            clearTimeout(timer);
            if (pending !== undefined)
                mp.abort_async_command(pending);
        }
        Object.keys(keys).forEach(function (key) { return mp.remove_key_binding("queue-" + key); });
        panel.remove();
        panelBounds = undefined;
        if (options.showEncodingStatus && lastStatus)
            drawStatus(lastStatus);
        else
            redrawFeedback === null || redrawFeedback === void 0 ? void 0 : redrawFeedback();
    }
    function refresh(command) {
        clearTimeout(timer);
        var args = [options.executable, "--mpv-queue"];
        if (command)
            args.push(command);
        var timeout = setTimeout(function () { return mp.abort_async_command(id); }, 5000);
        timer = timeout;
        var id = mp.command_native_async({
            name: "subprocess",
            args: args,
            playback_only: false, capture_stdout: true, capture_stderr: true,
        }, function (ok, result) {
            clearTimeout(timeout);
            if ((manager === null || manager === void 0 ? void 0 : manager.close) !== close || pending !== id)
                return;
            pending = undefined;
            busy = false;
            var previous = view;
            var reply = result;
            view = ok && (reply === null || reply === void 0 ? void 0 : reply.status) === 0 ? readQueue(reply.stdout) : undefined;
            notice = view ? (view.requests.length ? "" : "Queue empty")
                : command ? "Action unconfirmed · Check queue before retrying"
                    : /^No current main instance running\s*$/.test((reply === null || reply === void 0 ? void 0 : reply.stderr) || "")
                        ? "No running queue" : "Queue unavailable · Check pwebm version";
            if (firstSnapshot)
                selected = view === null || view === void 0 ? void 0 : view.requests[0];
            else {
                var old_1 = selected;
                selected = old_1 && (previous === null || previous === void 0 ? void 0 : previous.session) === (view === null || view === void 0 ? void 0 : view.session)
                    ? view === null || view === void 0 ? void 0 : view.requests.filter(function (row) { return row.id === old_1.id && row.active === old_1.active; })[0]
                    : undefined;
                if (view && !selected && view.requests.length)
                    notice = "Queue changed · Select a request";
            }
            if (view)
                firstSnapshot = false;
            if (!selected)
                confirming = false;
            draw();
            timer = setTimeout(function () { return refresh(); }, 1000);
        });
        pending = id;
    }
    hideStatus();
    manager = { close: close, draw: draw };
    Object.keys(keys).forEach(function (key) { return mp.add_forced_key_binding(key, "queue-" + key, keys[key]); });
    draw();
    refresh();
}
var _a;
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
    showFeedback("Burn subtitles", options.burnSubs ? "On" : "Off");
};
var statusCheckerId;
var lastStatus;
var pending;
var resizeOverlays = function () {
    manager === null || manager === void 0 ? void 0 : manager.draw();
    if (lastStatus)
        drawStatus(lastStatus);
    // Even if the panel is already at its minimum canvas, feedback can resize.
    redrawFeedback === null || redrawFeedback === void 0 ? void 0 : redrawFeedback();
};
mp.observe_property("osd-dimensions", "native", resizeOverlays);
mp.observe_property("display-hidpi-scale", "number", function (_, scale) {
    displayScale = scale && isFinite(scale) && scale > 0 ? scale : 1;
    resizeOverlays();
});
// An older status query can finish after a new encode or toggle.
var generation = 0;
var registerStatusChecker = function () {
    generation++;
    if (statusCheckerId !== undefined)
        return;
    if (discovery !== undefined || bridgeId) {
        // The detached request may start a fresh queue as this one shuts down.
        recheckOnEnd = true;
        return;
    }
    if (typeof mp.register_script_message === "function")
        startBridge();
    else
        fallbackToPolling();
};
var unregisterStatusChecker = function () {
    stopBridge();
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
        showFeedback("Encoding status", "Unavailable");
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
            // Exit 1 also covers IPC errors. Only the missing socket means the queue ended.
            var absent = ok && (process === null || process === void 0 ? void 0 : process.status) === 1 &&
                /^No current main instance running\s*$/.test(process.stderr);
            var monitored = !!lastStatus;
            unregisterStatusChecker();
            if (!absent)
                showFeedback("Encoding status", "Unavailable");
            else if (monitored)
                showFeedback("Encoding queue", "Ended");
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
    feedbackMotion: true,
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
    queueKeybinding: "",
};
mp.options.read_options(options, "pwebm-helper");
(_a = mp.register_script_message) === null || _a === void 0 ? void 0 : _a.call(mp, "pwebm-status", receiveStatus);
if (options.showEncodingStatus) {
    // run the checker as soon as we open mpv
    // we want to show anything that is encoding when switching mpv windows
    registerStatusChecker();
}
mp.add_key_binding(options.burnSubsKeybinding, "burn-subtitles", toggleBurnSubs);
mp.add_key_binding(options.showEncodingStatusKeybinding, "show-encoding-status", function () {
    options.showEncodingStatus = !options.showEncodingStatus;
    if (options.showEncodingStatus) {
        registerStatusChecker();
    }
    else {
        unregisterStatusChecker();
    }
    showFeedback("Encoding status", options.showEncodingStatus ? "On" : "Off");
});
mp.add_key_binding(undefined, "drag-status", panelButton, { complex: true });
mp.add_key_binding(options.statusDetailsKeybinding, "status-details", function () {
    options.statusDetails = !options.statusDetails;
    if (lastStatus) {
        drawStatus(lastStatus);
    }
    else {
        showFeedback("Progress", options.statusDetails ? "Detailed" : "Compact");
    }
});
mp.add_key_binding(options.keybinding1, "pwebm-encode1", function () {
    return encode(options.params1);
});
mp.add_key_binding(options.keybinding2, "pwebm-encode2", function () {
    return encode(options.params2);
});
mp.add_key_binding(options.queueKeybinding || undefined, "queue", function () {
    if (manager)
        manager.close();
    else
        openManager();
});
