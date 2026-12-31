-- Front-facing sprite rig. All positions are in the 1254 px source plane.
-- A single positive scale and translations are the only transforms.
local M = {}
local PATH, SIDE = "assets/capri.png", 1254
local texture, preparedSide
local body, left, right, bolt = {}, {}, {}, {}
local layers = { body, left, right, bolt }

-- Follow the transparent channels around the three floating islands. Adjacent
-- strips of one layer share an offset, even where the green bolt bends.
local function strip(layer, x, y, r, b)
    layer[#layer + 1] = { x = x, y = y, r = r, b = b }
end
strip(left, 0, 180, 140, 446)
strip(body, 140, 0, SIDE, 446)
strip(right, 1074, 446, SIDE, 768)
local top = 446
for _, band in ipairs({
    { 158, 575 }, { 303, 768 }, { 303, 858 }, { 308, 877 },
    { 316, 892 }, { 330, 909 }, { 355, 932 }, { 492, SIDE }
}) do
    strip(bolt, 0, top, band[1], band[2])
    strip(body, band[1], top, top < 768 and 1074 or SIDE, band[2])
    top = band[2]
end

local function loadTexture()
    -- Some CET versions allocate a descriptor even if decoding fails.
    -- Validate our one packaged RGBA atlas before entering the GPU loader.
    local file = io.open(PATH, "rb")
    if not file then return nil end
    local header = file:read(26)
    file:close()
    local dimension = string.char(0, 0, math.floor(SIDE / 256), SIDE % 256)
    if header ~= "\137PNG\r\n\26\n\0\0\0\13IHDR" .. dimension .. dimension .. "\8\6" then return nil end
    if not ImVec2 or not ImVec4 or not ImGui.Image then return nil end
    return ImGui.LoadTexture(PATH)
end

function M.available()
    if texture == nil then
        local ok, result = pcall(loadTexture)
        texture = ok and result or false
        if not texture then print("[Capricorn-EX] Cannot load " .. PATH .. " (CET 1.38+)") end
    end
    return texture ~= false
end

function M.release()
    if texture then texture:Release() end
    texture, preparedSide = nil, nil
end

function M.failed()
    return texture == false
end

function M.retry()
    if texture == false then texture = nil end
end

local function drawLayer(layer, x, y, unit)
    for _, tile in ipairs(layer) do
        ImGui.SetCursorScreenPos(x + tile.x * unit, y + tile.y * unit)
        ImGui.Image(texture, tile.size, tile.uv0, tile.uv1)
    end
end

-- Each key is elapsed seconds, lift and shard spread in source pixels. The
-- last pose holds until the next cue. Anticipation precedes the quick poses.
local poses = {
    idle = { { 0, 0, 0 } },
    listening = { { 0, 0, 0 }, { 0.12, 30, -24 }, { 0.38, 13, -14 } },
    speaking = { { 0, 0, 0 }, { 0.10, 16, 25 }, { 0.31, 0, 6 } },
    thinking = { { 0, 0, 0 }, { 0.18, -14, -9 }, { 0.62, 13, 12 } },
    playful = { { 0, 0, 0 }, { 0.12, -22, -14 }, { 0.32, 52, 37 }, { 0.54, -5, 12 },
        { 0.72, 25, 24 }, { 1.04, 0, 9 } },
    teasing = { { 0, 0, 0 }, { 0.36, -23, -6 }, { 0.49, 16, 33 }, { 0.86, -6, 12 } },
    combat_high = { { 0, 0, 0 }, { 0.10, 38, 52 }, { 0.26, 19, 30 } },
    swarm_eyes = { { 0, 0, 0 }, { 0.20, -12, -18 }, { 0.52, 17, 36 }, { 0.97, 6, 23 } },
    blackwall_breach = { { 0, 0, 0 }, { 0.15, -24, -20 }, { 0.28, 24, 39 }, { 0.42, -9, 16 }, { 0.69, 11, 38 } }
}

local function poseAt(keys, age)
    local prev = keys[1]
    for i = 2, #keys do
        local nextKey = keys[i]
        if age < nextKey[1] then
            local t = (age - prev[1]) / (nextKey[1] - prev[1])
            t = t * t * (3 - 2 * t)
            return prev[2] + (nextKey[2] - prev[2])*t, prev[3] + (nextKey[3] - prev[3])*t
        end
        prev = nextKey
    end
    return prev[2], prev[3]
end

-- Carry the previous pose through interruptions, even at low frame rates.
local frame = { voice = 0, lift = 0, spread = 0, interference = 0 }
function M.advance(now, state, audio, glitch, restart)
    if state ~= frame.state or restart then
        frame.fromLift, frame.fromSpread = frame.lift, frame.spread
        frame.state, frame.entered = state, now
    end
    local dt = frame.time and math.max(0, now - frame.time) or 1
    frame.time = now
    local age = now - frame.entered
    frame.age = age
    local voice = (state == "speaking" or state == "swarm_eyes" or state == "blackwall_breach")
        and math.min(1, math.sqrt(math.max(0, audio))) or 0
    frame.voice = frame.voice + (voice - frame.voice) * (1 - math.exp(-dt / (voice > frame.voice and 0.042 or 0.14)))
    local lift, spread = poseAt(poses[state], age)
    local mix = math.min(1, age / 0.10)
    frame.lift = frame.fromLift + (lift - frame.fromLift) * mix
    frame.spread = frame.fromSpread + (spread - frame.fromSpread) * mix
    local blend = 1 - math.exp(-dt / 0.09)
    local noise = math.max(0, math.min(1, glitch / 3))
    frame.interference = frame.interference + (noise - frame.interference) * blend
    return frame
end

local function pulse(phase, center, halfWidth)
    return math.max(0, 1 - math.abs(phase - center) / halfWidth)
end

-- The visor and jaw stay registered to the body. Only the eyelids, eye
-- highlights and the white triangular mouth change over the source artwork.
local function expression(list, x, y, u, ink, lime)
    local wink = frame.state == "teasing"
    local smile = frame.state == "playful" and pulse(frame.age % 2.12, 0.36, 0.33) or 0
    local blink = pulse(frame.age % 3.73, 2.82, 0.115)
    local white = ImGui.GetColorU32(1, 1, 1, 1)
    for eye = 1, 2 do
        local ex, ey = x + (eye == 1 and 662 or 725) * u, y + (eye == 1 and 531 or 530) * u
        local lid = eye == 2 and wink and math.max(blink, pulse(frame.age % 2.27, 0.54, 0.29) * 2) or blink
        local radius = math.max(2.05, 16 * u)
        ImGui.ImDrawListAddCircleFilled(list, ex, ey, radius, ink)
        if smile > 0.25 then
            local r = radius * 0.94
            ImGui.ImDrawListAddLine(list, ex-r, ey+r*0.3, ex, ey-r*0.5, lime, math.max(1, 7*u))
            ImGui.ImDrawListAddLine(list, ex, ey-r*0.5, ex+r, ey+r*0.3, lime, math.max(1, 7*u))
        elseif lid > 0.16 then
            local h = (1 - math.min(1, lid)) * 11 * u
            ImGui.ImDrawListAddLine(list, ex - 12 * u, ey, ex, ey - h, lime, math.max(1, u * 6))
            ImGui.ImDrawListAddLine(list, ex, ey - h, ex + 12 * u, ey, lime, math.max(1, u * 6))
        else
            ImGui.ImDrawListAddCircleFilled(list, ex, ey, radius * (0.78 + frame.voice * 0.13),
                ImGui.GetColorU32(0.08, 0.65 + frame.voice * 0.33, 1, 1))
            ImGui.ImDrawListAddCircleFilled(list, ex, ey, radius * 0.51, ink)
            ImGui.ImDrawListAddCircleFilled(list, ex - 4 * u, ey - 4 * u, math.max(0.72, 4 * u), white)
        end
    end

    local open = frame.voice * (0.78 + 0.22 * math.sin(frame.time * 29))
    local half = (wink and 25 or 20) + 7*smile - 4*open
    ImGui.ImDrawListAddQuadFilled(list, x + 668*u, y + 554*u, x + 720*u, y + 551*u,
        x + 696*u, y + 585*u, x + 678*u, y + 575*u, ink)
    ImGui.ImDrawListAddTriangleFilled(list, x + (694-half)*u, y + 558*u, x + (694+half)*u,
        y + (wink and 551 or 555)*u, x + 693*u, y + (571 + 10*smile + 21*open)*u, white)
end

local function field(list, x, y, u, lime, pink)
    local state, age = frame.state, frame.age
    if state == "listening" or state == "speaking" then
        -- Paired sound fronts converge on the listener and leave the speaker.
        for n = 0, 2 do
            local phase = (age * 0.82 + n / 3) % 1
            local distance = state == "listening" and 1 - phase or phase
            local h = (38 + 58 * distance) * u
            local color = ImGui.GetColorU32(0.12, 1, 0.7,
                math.sin(phase * math.pi) * (state == "listening" and 0.85 or frame.voice))
            for side = -1, 1, 2 do
                local cx, cy = x + (671 + side * (162 + 137 * distance)) * u, y + 727 * u
                ImGui.ImDrawListAddLine(list, cx, cy - h, cx + side * 29*u, cy, color, 10*u)
                ImGui.ImDrawListAddLine(list, cx + side * 29*u, cy, cx, cy + h, color, 10*u)
            end
        end
    elseif state == "thinking" then
        for n = 1, 3 do
            local phase = (age * 3 - n * 0.62) % (math.pi * 2)
            local cx = x + (380 + n * 54)*u
            local cy = y + (752 - 50 * math.max(0, math.sin(phase))^3)*u
            local r = 17*u
            ImGui.ImDrawListAddQuadFilled(list, cx, cy-r, cx+r, cy, cx, cy+r, cx-r, cy, lime)
        end
    elseif state == "playful" then
        for n = 1, 3 do
            local phase = (age * 0.85 + n * 0.36) % 1
            local cx = x + (n == 2 and 390 or 827 + n * 68)*u
            local cy = y + (831 - phase * 175)*u
            local r = math.sin(phase * math.pi)^2 * 54*u
            ImGui.ImDrawListAddQuadFilled(list, cx, cy-r, cx+r*0.2, cy, cx, cy+r, cx-r*0.2, cy, lime)
            ImGui.ImDrawListAddQuadFilled(list, cx-r, cy, cx, cy-r*0.17, cx+r, cy, cx, cy+r*0.17, lime)
        end
    elseif state == "teasing" then
        -- A single travelling glint punctuates the wink.
        local phase = age % 2.27
        local power = pulse(phase, 0.54, 0.34)
        local cx, cy = x + (804 + phase * 123)*u, y + (681 - phase * 56)*u
        local r = power * 77*u
        ImGui.ImDrawListAddQuadFilled(list, cx-r, cy, cx, cy-r*0.22, cx+r, cy, cx, cy+r*0.22, lime)
        ImGui.ImDrawListAddQuadFilled(list, cx, cy-r, cx+r*0.2, cy, cx, cy+r, cx-r*0.2, cy, lime)
    elseif state == "combat_high" then
        for side = -1, 1, 2 do
            for n = 0, 2 do
                local edge = x + (686 + side * (151 + n*39 + 18*math.sin(age * 6)))*u
                local cy = y + (729 + 18*n)*u
                ImGui.ImDrawListAddLine(list, edge, cy, edge + side * 66*u, cy - 101*u, pink, 14*u)
            end
        end
    elseif state == "blackwall_breach" then
        -- Keep all falling packets behind the face. No full-screen strobe.
        for n = 1, 16 do
            local phase = (age * (0.45 + (n % 5)*0.12) + n*0.38197) % 1
            local cx, cy = x + (5 + n*73)*u, y + phase * 1050*u
            local length = (65 + n % 4 * 38)*u
            local rift = ImGui.GetColorU32(1, 0.035, 0.18, 0.84 * math.sin(phase * math.pi))
            ImGui.ImDrawListAddLine(list, cx, cy, cx, cy+length, rift, (6 + n % 3 * 5)*u)
            ImGui.ImDrawListAddRectFilled(list, cx-6*u, cy+length, cx+6*u, cy+length+22*u, pink, 0)
        end
    end
end

local eyes = { {330,313}, {445,243}, {543,364}, {647,191}, {743,288}, {859,382}, {956,280}, {519,159} }

function M.draw(list, x, y, side)
    local u = side / SIDE
    if preparedSide ~= side then
        for _, layer in ipairs(layers) do
            for _, tile in ipairs(layer) do
                tile.uv0 = ImVec2.new(tile.x / SIDE, tile.y / SIDE)
                tile.uv1 = ImVec2.new(tile.r / SIDE, tile.b / SIDE)
                tile.size = ImVec2.new((tile.r - tile.x)*u, (tile.b - tile.y)*u)
            end
        end
        preparedSide = side
    end
    local now, age = frame.time, frame.age
    local ink = ImGui.GetColorU32(0.065, 0.015, 0.095, 1)
    local lime = ImGui.GetColorU32(0.16, 1, 0.66, 1)
    local pink = ImGui.GetColorU32(1, 0.06, 0.3, 1)
    local spread = math.min(62, frame.spread + frame.voice * 23)
    local float = math.sin(now * 1.84) * 19 + math.sin(now * 3.68) * 4
    local bodyY = y + (float - frame.lift - frame.voice * 13) * u
    field(list, x, bodyY, u, lime, pink)

    -- Only the detached satellites and short interference echoes move sideways.
    local fault = frame.state == "blackwall_breach" and 1
        or math.max(frame.interference, frame.state == "teasing" and 0.6 or 0)
    local burst = fault * pulse(age % 1.62, 0.45, 0.13)
    if burst > 0.01 then
        local shift = (19 + 46 * burst) * u
        local echo = ImVec4.new(1, 0.38, 0.85, burst * 0.58)
        for _, tile in ipairs(body) do
            if tile.y == 0 or tile.y == 575 then
                ImGui.SetCursorScreenPos(x + tile.x*u + (tile.y == 0 and shift or -shift), bodyY + tile.y*u)
                ImGui.Image(texture, tile.size, tile.uv0, tile.uv1, echo)
            end
        end
    end
    drawLayer(body, x, bodyY, u)
    drawLayer(left, x - (spread + 12*math.sin(now*3))*u, bodyY + 37*math.cos(now*3.5)*u, u)
    drawLayer(right, x + (spread + 13*math.cos(now*2.7))*u, bodyY + 44*math.sin(now*3.3)*u, u)
    drawLayer(bolt, x - (spread*0.69 + 16*math.sin(now*2.6))*u, bodyY + (18*math.sin(now*2.2+1) + frame.lift*0.62)*u, u)
    expression(list, x, bodyY, u, ink, lime)

    if frame.state == "swarm_eyes" then
        for n, point in ipairs(eyes) do
            local cx, cy = x + point[1]*u, bodyY + point[2]*u
            local w = (35 + n%3 * 8)*u
            local reveal = math.max(0, math.min(1, (age - n * 0.055) * 9))
            local h = reveal * (1 - pulse((age + n*0.24) % 2.3, 1, 0.24)) * w * 0.62
            ImGui.ImDrawListAddQuadFilled(list, cx-w, cy, cx, cy-h, cx+w, cy, cx, cy+h, ink)
            if h > 1 then
                ImGui.ImDrawListAddCircleFilled(list, cx, cy, h*0.76, lime)
                ImGui.ImDrawListAddCircleFilled(list, cx, cy, h*0.48, ink)
            end
        end
    end
end

return M
