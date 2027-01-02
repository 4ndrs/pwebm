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
        var _a = JSON.parse(status), stage = _a.stage, current = _a.current, total = _a.total, tries = _a.tries, percentage_1 = _a.percentage;
        if (!count(current) || !count(total) || current > total)
            return { stage: "IDLE" };
        var progress = typeof percentage_1 === "number" && isFinite(percentage_1)
            ? percentage_1 : undefined;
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
var targets = [];
var pressed;
var hovered;
function redrawPanel() {
    if (manager)
        manager.draw();
    else if (lastStatus)
        drawStatus(lastStatus);
}
function hit(pos) {
    if (!frame)
        return;
    var x = pos.x - frame.left;
    var y = pos.y - frame.top;
    for (var _i = 0, targets_1 = targets; _i < targets_1.length; _i++) {
        var target = targets_1[_i];
        if (x >= target.x && x < target.x + target.w && y >= target.y && y < target.y + target.h)
            return target;
    }
}
var followPointer = function () {
    var _a;
    var pos = pointer();
    if (!pos || !frame || !placement)
        return;
    if (!grab) {
        var key = (_a = hit(pos)) === null || _a === void 0 ? void 0 : _a.key;
        if (key !== hovered) {
            hovered = key;
            redrawPanel();
        }
        return;
    }
    // Store fractions of the available space, so placement survives resizing.
    var fraction = function (distance, travel, fallback) {
        return travel ? Math.max(0, Math.min(1, distance / travel)) : fallback;
    };
    placement = {
        x: fraction(pos.x - grab.x - margin, frame.travelX, placement.x),
        y: fraction(pos.y - grab.y - margin, frame.travelY, placement.y),
    };
    redrawPanel();
};
var stopDragging = function () {
    pressed = undefined;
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
        if (!frame)
            return;
        var t = (mp.get_time() - start) * 40;
        var remaining = t < 6.4 ? (1 + t) * Math.exp(-t) : 0;
        placement = { x: x + (from.x - x) * remaining, y: y + (from.y - y) * remaining };
        redrawPanel();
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
        var target = hit(pos);
        pressed = target && { key: target.key, at: mp.get_time() };
        if (!pressed && (!manager || pos.y - frame.top < 40))
            grab = { x: pos.x - frame.left, y: pos.y - frame.top };
    }
    else if (event.event === "up" && pressed) {
        var pos = pointer();
        var target = pos && hit(pos);
        var key = pressed.key, at = pressed.at;
        pressed = undefined;
        if (target && key === target.key)
            target.run(at);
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
    if (frame) {
        mp.unobserve_property(followPointer);
        mp.commandv("disable-section", section);
    }
    targets = [];
    hovered = undefined;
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
        if (enable) {
            mp.commandv("enable-section", section);
            mp.observe_property("mouse-pos", "native", followPointer);
        }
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
    // Circular caps use the cubic approximation of a quarter circle.
    var d = r * 0.447715;
    var path = [
        "m", r, 0, "l", w - r, 0, "b", w - d, 0, w, d, w, r,
        "l", w, h - r, "b", w, h - d, w - d, h, w - r, h,
        "l", r, h, "b", d, h, 0, h - d, 0, h - r,
        "l", 0, r, "b", 0, d, d, 0, r, 0,
    ];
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
var passName = function (status) { return ({
    "IDLE": "Waiting for encoder",
    "FIRST-PASS": "Pass 1 of 2",
    "SECOND-PASS": "Pass 2 of 2",
    "SINGLE-PASS": "Single pass",
})[status.stage]; };
var percentage = function (status) {
    return "percentage" in status && status.percentage !== undefined
        ? Math.max(0, Math.min(100, Math.round(status.percentage))) : undefined;
};
var panelZoom = 1;
var zoomTimer;
function stopZoom() {
    clearTimeout(zoomTimer);
    zoomTimer = undefined;
    panelZoom = 1;
}
function animatePanel(expanding) {
    stopZoom();
    if (!options.feedbackMotion)
        return;
    var start = mp.get_time();
    var step = function () {
        var t = (mp.get_time() - start) * 25;
        if (t >= 6)
            stopZoom();
        else {
            panelZoom = 1 + (expanding ? -0.1 : 0.08) * Math.exp(-t) * Math.cos(t);
            zoomTimer = setTimeout(step, 16);
        }
        redrawPanel();
    };
    step();
}
function panelCanvas(width, height) {
    var size = mp.get_osd_size();
    var scale = Math.max(0.5, Math.min(2, options.statusScale));
    // Zoom the fitted panel too. Cap overshoot when there is no spare room.
    var fit = Math.min(1, panelZoom);
    var _a = overlayCanvas(size, (width + margin * 2) / fit, (height + (manager ? 126 : margin * 2)) / fit, scale * panelZoom), canvasWidth = _a.width, canvasHeight = _a.height;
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
        return lines.push(at(x, y, color) + "\\an7\\alpha&H" + alpha + "&\\p4}" + roundedBox(w, h, r));
    };
    var text = function (x, y, label, font, color, right, limit) {
        if (right === void 0) { right = false; }
        if (limit === void 0) { limit = 0; }
        var fit = "";
        if (limit) {
            // Fit wide fallback fonts and keep a hard boundary between adjacent columns.
            var start = left + x - (right ? limit : 0);
            var units = label.replace(/[\x00-\x7f]/g, "").length;
            var estimate = font * (units + (label.length - units) * 0.6);
            fit = "\\clip(" + start + "," + top + "," + (start + limit) + "," + (top + height) + ")" +
                "\\fscx" + Math.min(100, Math.floor(limit * 100 / Math.max(1, estimate)));
        }
        lines.push(at(x, y, color) + "\\an" + (right ? 6 : 4) + fit + "\\q2\\fnArial\\b1\\fs" + font + "}" + label);
    };
    box(0, 0, width, height, 15, "211A14", alpha);
    // Three signal bars next to the wordmark.
    box(16, 16, 3, 7, 1, accent);
    box(21, 12, 3, 15, 1, accent);
    box(26, 14, 3, 11, 1, accent);
    text(37, 20, "PWEBM", 15, accent);
    var icon = function (x, y, color, path) {
        return lines.push(at(x, y, color) + "\\an7\\p1}" + path);
    };
    targets = [];
    var target = function (key, x, y, w, h, run) {
        targets.push({ key: key, x: x, y: y, w: w, h: h, run: run });
        return hovered === key;
    };
    if (frame) {
        var x = width - 44;
        var over = target(manager ? "collapse" : "expand", x, 8, 29, 25, toggleDetails);
        box(x, 8, 29, 25, 7, over ? "504437" : "382F26");
        // Four corners point outwards when compact and inwards when expanded.
        for (var _i = 0, _c = [-1, 1]; _i < _c.length; _i++) {
            var dx = _c[_i];
            for (var _d = 0, _e = [-1, 1]; _d < _e.length; _d++) {
                var dy = _e[_d];
                var px = x + 14 + dx * (manager ? 2 : 6);
                var py = 20 + dy * (manager ? 2 : 6);
                box(px - (dx === (manager ? -1 : 1) ? 4 : 0), py, 5, 1, 0, white);
                box(px, py - (dy === (manager ? -1 : 1) ? 4 : 0), 1, 5, 0, white);
            }
        }
    }
    function finish() {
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
    }
    return { box: box, text: text, finish: finish, accent: accent, icon: icon, target: target };
}
var drawStatus = function (status) {
    if (manager)
        return manager.statusChanged();
    if (options.statusDetails)
        return openManager();
    var width = 270;
    var percent = percentage(status);
    var _a = panelCanvas(width, percent === undefined ? 68 : 82), text = _a.text, box = _a.box, finish = _a.finish, accent = _a.accent;
    if (status.stage !== "IDLE")
        text(width - 49, 20, status.current + " / " + status.total, 16, muted, true);
    var pass = passName(status);
    text(16, 47, pass, 20, white);
    if ("tries" in status && status.tries > 1)
        text(129, 47, "Try " + status.tries, 16, "79CDFF");
    if (percent !== undefined) {
        text(width - 16, 46, percent + "%", 24, white, true);
        var track = width - 32;
        box(16, 63, track, 5, 2.5, "51463A");
        if (percent > 0)
            box(16, 63, Math.round(track * percent / 100), 5, 2.5, accent);
    }
    finish();
};
var hideStatus = function () {
    if (manager)
        return;
    stopZoom();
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
            roundedBox(w, h, r));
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
        unregisterStatusChecker(true);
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
    var _a;
    try {
        var view = JSON.parse(stdout);
        if (typeof view.session === "string" && view.session &&
            typeof view.paused === "boolean" && Array.isArray(view.requests) &&
            view.requests.every(function (row) { return row && typeof row.label === "string" &&
                typeof row.active === "boolean" && count(row.id) &&
                Array.isArray(row.ranges) && row.ranges.length <= 2 &&
                row.ranges.every(function (range) { return typeof range === "string"; }); })) {
            var progress = parseStatus(JSON.stringify(view.progress));
            if (progress.stage === "IDLE" && ((_a = view.progress) === null || _a === void 0 ? void 0 : _a.stage) !== "IDLE")
                return;
            view.progress = progress;
            return view;
        }
    }
    catch (_b) {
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
    var followsMonitor = !!lastStatus;
    var monitoringEnded = false;
    var view;
    var notice = "Loading…";
    var timer;
    var pending;
    var selected;
    var busy = false;
    var confirming = false;
    var confirmAfter = 0;
    var firstSnapshot = true;
    function select(row) {
        selected = row;
        confirming = false;
        notice = "";
        draw();
    }
    function move(delta) {
        if (!view || busy || !view.requests.length)
            return;
        var rows = view.requests;
        var index = selected ? rows.indexOf(selected) + delta : 0;
        select(rows[Math.max(0, Math.min(rows.length - 1, index))]);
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
            confirmAfter = mp.get_time() + 0.5;
            draw();
        },
        p: function () { return send((view === null || view === void 0 ? void 0 : view.paused) ? "--resume-queue" : "--pause-queue"); },
    };
    var bound = false;
    function bindActions(enable) {
        if (bound === enable)
            return;
        bound = enable;
        Object.keys(keys).forEach(function (key) {
            if (key === "ESC")
                return;
            if (enable)
                mp.add_forced_key_binding(key, "queue-" + key, keys[key]);
            else
                mp.remove_key_binding("queue-" + key);
        });
    }
    function draw() {
        var _a;
        var rows = (view === null || view === void 0 ? void 0 : view.requests) || [];
        var active = ((_a = rows[0]) === null || _a === void 0 ? void 0 : _a.active) ? rows[0] : undefined;
        var waiting = active ? rows.slice(1) : rows;
        var index = selected ? waiting.indexOf(selected) : -1;
        var first = index > 0 ? Math.floor(index / 3) * 3 : 0;
        var visible = waiting.slice(first, first + 3);
        var progress = (view === null || view === void 0 ? void 0 : view.progress) || lastStatus || { stage: "IDLE" };
        var percent = percentage(progress);
        var ranges = (selected === null || selected === void 0 ? void 0 : selected.ranges) || [];
        var listTop = active || !view ? 148 : 94;
        var footer = listTop + visible.length * 39 + 18;
        var height = footer + (options.statusDraggable && setMouseArea ? 75 : 95) + ranges.length * 16;
        var _b = panelCanvas(476, height), box = _b.box, text = _b.text, finish = _b.finish, accent = _b.accent, icon = _b.icon, hitBox = _b.target;
        // A click can span a refresh. Its release must still refer to the same job.
        var identity = function (row) { return [view === null || view === void 0 ? void 0 : view.session, row === null || row === void 0 ? void 0 : row.id, row === null || row === void 0 ? void 0 : row.active].join("/"); };
        var pick = function (row, y, h) {
            var hover = !busy && hitBox(identity(row), 15, y, 446, h, function () { return select(row); });
            if (row === selected || hover)
                box(15, y, 446, h, 9, row === selected ? "393B22" : "372F26");
        };
        var danger = "9394FF";
        var pages = waiting.length > 3;
        var state = (view === null || view === void 0 ? void 0 : view.paused) ? "Queue paused" : waiting.length + " waiting";
        if (pages && frame) {
            var page = function (x, next, arrow) {
                var row = waiting[next];
                var hover = row && !busy && hitBox("page" + identity(row), x, 8, 28, 25, function () { return select(row); });
                box(x, 8, 28, 25, 7, hover ? "504437" : "382F26");
                text(x + 9, 20, arrow, 21, row ? white : "867D75");
            };
            text(198, 20, (first + 1) + "–" + (first + visible.length), 13, muted, true);
            page(210, first - 3, "‹");
            page(246, first + 3, "›");
        }
        text(420, 20, view ? state : "QUEUE", 14, muted, true);
        if (active || !view) {
            if (active)
                pick(active, 42, 90);
            if (active) {
                text(25, 63, "#" + active.id, 13, muted);
                text(71, 63, shortName(active.label), 19, white, false, 304);
            }
            else
                text(25, 63, passName(progress), 18, white);
            if (percent !== undefined) {
                text(451, 63, percent + "%", 24, white, true);
                box(25, 83, 426, 6, 3, "51463A");
                if (percent)
                    box(25, 83, Math.round(426 * percent / 100), 6, 3, accent);
            }
            var attempt = "tries" in progress ? "   ·   Attempt " + progress.tries : "";
            var summary = active ? passName(progress) : progress.stage === "IDLE" ? "" :
                (progress.total - progress.current) + " queued";
            text(25, 109, summary + attempt, 13, muted);
            if (active === null || active === void 0 ? void 0 : active.ranges.length)
                text(451, 109, queueText(active.ranges[0]), 13, muted, true, 222);
        }
        else
            text(19, 62, waiting.length ? "Waiting for resume" : "Queue complete", 16, accent);
        if (waiting.length)
            box(21, listTop - 8, 434, 1, 0, "473A30");
        visible.forEach(function (row, i) {
            var y = listTop + i * 39;
            var color = selected === row ? accent : muted;
            pick(row, y, 39);
            text(25, y + 20, "#" + row.id, 13, color);
            text(65, y + 20, shortName(row.label), 15, white, false, row === waiting[0] ? 166 : 208);
            if (row === waiting[0]) {
                box(237, y + 10, 44, 19, 6, "49482C");
                text(244, y + 20, "NEXT", 11, accent);
            }
            if (row.ranges.length)
                text(451, y + 20, queueText(row.ranges[0]), 12, color, true, 164);
        });
        var target = selected ? "#" + selected.id + "  ·  " + shortName(selected.label) : "";
        var hint = (view === null || view === void 0 ? void 0 : view.paused) ? (active ? "Current encode can finish" : "Resume to start next") :
            "↑ ↓  Select   ·   Esc  Close";
        var prompt = confirming ? "Cancel " + target + "?   Enter to confirm" :
            notice || "Selected " + target;
        text(18, footer, busy ? "Updating…" : prompt, 13, confirming ? danger : muted, false, confirming || !view ? 440 : 276);
        if (!confirming && view)
            text(458, footer, hint, 12, muted, true);
        ranges.forEach(function (range, i) { return text(18, footer + 16 * (i + 1), queueText(range), 13, accent, false, 440); });
        if (!frame && view)
            text(18, height - 64, confirming ? "Enter  Confirm     X  Keep job     Esc  Close" :
                "↑ ↓  Select     Enter  Next     P  Pause / resume     X  Cancel     Esc  Close", 12, muted);
        var button = function (x, w, label, fill, color, run, path) {
            var hover = !busy && run && hitBox(label + identity(selected), x, height - 51, w, 36, run);
            box(x, height - 51, w, 36, 8, hover ? (fill === accent ? white : "504437") : fill);
            var fg = !busy && run ? color : "867D75";
            if (path)
                icon(x + 12, height - 39, fg, path);
            text(x + (path ? 34 : 13), height - 33, label, 14, fg);
        };
        if (confirming) {
            button(15, 115, "Keep job", "372B22", white, keys.x);
            button(260, 201, "Confirm cancellation", "302035", danger, function (pressedAt) {
                if (pressedAt >= confirmAfter)
                    keys.ENTER();
            });
        }
        else if (view) {
            button(15, 136, view.paused ? "Resume" : "Pause queue", "372B22", white, keys.p, view.paused ? "m 0 0 l 11 6 0 12" : "m 0 0 l 3 0 3 12 0 12 m 7 0 l 10 0 10 12 7 12");
            button(159, 143, "Encode next", index > 0 ? accent : "453E31", ink, index > 0 ? keys.ENTER : undefined, "m 0 0 l 7 6 0 12 m 8 0 l 15 6 8 12");
            button(356, 105, "Cancel", "302035", danger, selected ? keys.x : undefined, "m 0 2 l 2 0 6 4 10 0 12 2 8 6 12 10 10 12 6 8 2 12 0 10 4 6");
        }
        finish();
    }
    function close() {
        manager = undefined;
        if (!busy) {
            clearTimeout(timer);
            if (pending !== undefined)
                mp.abort_async_command(pending);
        }
        bindActions(false);
        mp.remove_key_binding("queue-ESC");
        options.statusDetails = false;
        hideStatus();
        if (options.showEncodingStatus && lastStatus) {
            drawStatus(lastStatus);
            animatePanel(false);
        }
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
            var absent = /^No current main instance running\s*$/.test((reply === null || reply === void 0 ? void 0 : reply.stderr) || "");
            if (absent && monitoringEnded) {
                close();
                return;
            }
            bindActions(!!view);
            notice = view ? (view.requests.length ? "" : "Queue empty")
                : command ? "Action unconfirmed · Check queue before retrying"
                    : absent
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
    options.statusDetails = true;
    manager = {
        close: close,
        draw: draw,
        statusChanged: function () {
            // Older CLIs can still supply read-only progress. Never mix it with live rows.
            if (!view)
                draw();
        },
        monitorEnded: function () {
            if (!followsMonitor)
                return;
            // A newer live session may already own the socket. Let its own read
            // determine when to close, without resending or aborting any action.
            monitoringEnded = true;
            if (!view)
                close();
        },
    };
    mp.add_forced_key_binding("ESC", "queue-ESC", close);
    draw();
    animatePanel(true);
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
var unregisterStatusChecker = function (ended) {
    if (ended === void 0) { ended = false; }
    stopBridge();
    clearInterval(statusCheckerId);
    statusCheckerId = undefined;
    if (pending !== undefined)
        mp.abort_async_command(pending);
    lastStatus = undefined;
    if (ended)
        manager === null || manager === void 0 ? void 0 : manager.monitorEnded();
    hideStatus();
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
            unregisterStatusChecker(absent);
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
    options.showEncodingStatus = !manager && !options.showEncodingStatus;
    if (manager)
        manager.close();
    if (options.showEncodingStatus) {
        registerStatusChecker();
    }
    else {
        unregisterStatusChecker();
    }
    showFeedback("Encoding status", options.showEncodingStatus ? "On" : "Off");
});
mp.add_key_binding(undefined, "drag-status", panelButton, { complex: true });
function toggleDetails() {
    if (manager)
        manager.close();
    else
        openManager();
}
mp.add_key_binding(options.statusDetailsKeybinding, "status-details", toggleDetails);
mp.add_key_binding(options.keybinding1, "pwebm-encode1", function () {
    return encode(options.params1);
});
mp.add_key_binding(options.keybinding2, "pwebm-encode2", function () {
    return encode(options.params2);
});
mp.add_key_binding(options.queueKeybinding || undefined, "queue", toggleDetails);
