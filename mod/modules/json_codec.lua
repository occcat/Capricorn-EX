-- Uses CET built-in json library with safe pcall wrappers.
local M = {}

function M.encode(value)
    if json and type(json.encode) == "function" then
        local ok, res = pcall(json.encode, value)
        if ok and type(res) == "string" then
            return res
        end
    end
    return "{}"
end

function M.decode(raw)
    if type(raw) ~= "string" or raw == "" then
        return nil
    end
    if json and type(json.decode) == "function" then
        local ok, res = pcall(json.decode, raw)
        if ok and type(res) == "table" then
            return res
        end
    end
    return nil
end

return M
