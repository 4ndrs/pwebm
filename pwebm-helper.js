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
var parseStatus = function (status) {
    try {
        var parsed = JSON.parse(status);
        // just a simple check to make sure the parsed object is valid
        if (typeof parsed.stage !== "string" ||
            (parsed.stage !== "IDLE" &&
                parsed.stage !== "SINGLE-PASS" &&
                parsed.stage !== "FIRST-PASS" &&
                parsed.stage !== "SECOND-PASS")) {
            throw new Error("Invalid status object");
        }
        return parsed;
    }
    catch (_a) {
        return { stage: "IDLE" };
    }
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
var assertNever = function (value) {
    throw new Error("Unexpected value: ".concat(value));
};
var statusCheckerId;
var registerStatusChecker = function () {
    if (statusCheckerId !== undefined) {
        return;
    }
    statusCheckerId = setInterval(showStatusInOSD, 500);
};
var unregisterStatusChecker = function () {
    clearInterval(statusCheckerId);
    statusCheckerId = undefined;
};
var encodingDetected = false;
var showStatusInOSD = function () {
    var COLORS = {
        BLUE: "{\\b1\\c&HF5B158&}",
        YELLOW: "{\\b1\\c&H059e3ff&}",
    };
    var process = mp.command_native({
        name: "subprocess",
        args: [options.executable, "-status"],
        capture_stdout: true,
        capture_stderr: true,
    });
    if (process.status !== 0) {
        unregisterStatusChecker();
        if (encodingDetected) {
            mp.osd_message("All encodings finished!", 3);
            encodingDetected = false;
        }
        return;
    }
    encodingDetected = true;
    var status = parseStatus(process.stdout);
    var message;
    switch (status.stage) {
        case "IDLE":
            message = "Encoder is idling";
            break;
        case "SINGLE-PASS":
            if (status.percentage === undefined) {
                message = "Encoding ".concat(status.current, " of ").concat(status.total, ": ").concat(COLORS.BLUE, "Processing the single pass");
                break;
            }
            message = "Encoding ".concat(status.current, " of ").concat(status.total, ": ").concat(COLORS.BLUE).concat(status.percentage, "%");
            break;
        case "FIRST-PASS":
            message =
                "Encoding ".concat(status.current, " of ").concat(status.total, ": ").concat(COLORS.BLUE, "Processing the first pass") +
                    (status.tries > 1 ? " ".concat(COLORS.YELLOW, "(try ").concat(status.tries, ")") : "");
            break;
        case "SECOND-PASS":
            if (status.percentage === undefined) {
                message =
                    "Encoding ".concat(status.current, " of ").concat(status.total, ": ").concat(COLORS.BLUE, "Processing the second pass") +
                        (status.tries > 1 ? " ".concat(COLORS.YELLOW, "(try ").concat(status.tries, ")") : "");
                break;
            }
            message =
                "Encoding ".concat(status.current, " of ").concat(status.total, ": ").concat(COLORS.BLUE).concat(status.percentage, "%") +
                    (status.tries > 1 ? " ".concat(COLORS.YELLOW, "(try ").concat(status.tries, ")") : "");
            break;
        default:
            assertNever(status);
    }
    var assStop = mp.get_property("osd-ass-cc/1");
    var assStart = mp.get_property("osd-ass-cc/0");
    mp.osd_message(assStart + message + assStop, 3);
};
var options = {
    executable: "pwebm",
    params1: "",
    params2: "-c:v libx264 -crf 18",
    burnSubs: false,
    inputSeeking: false,
    showEncodingStatus: false,
    // keybindings
    keybinding1: "ctrl+o",
    keybinding2: "ctrl+shift+o",
    burnSubsKeybinding: "ctrl+v",
    showEncodingStatusKeybinding: "ctrl+s",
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
mp.add_key_binding(options.keybinding1, "pwebm-encode1", function () {
    return encode(options.params1);
});
mp.add_key_binding(options.keybinding2, "pwebm-encode2", function () {
    return encode(options.params2);
});
