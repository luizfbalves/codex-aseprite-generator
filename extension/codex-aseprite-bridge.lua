local ws = nil
local plugin_ref = nil
local request_counter = 1
local status_dialog = nil
local latest_job_id = nil

local function next_request_id()
  local id = tostring(request_counter)
  request_counter = request_counter + 1
  return id
end

local function send_message(payload)
  if ws == nil then
    app.alert("Codex Bridge is not connected.")
    return false
  end

  ws:sendText(json.encode(payload))
  return true
end

local function respond(id, ok, result, err)
  if ws == nil then
    return
  end

  ws:sendText(json.encode({
    type = "response",
    id = id,
    ok = ok,
    result = result,
    error = err
  }))
end

local function last_events_text(job)
  if job == nil or job.events == nil then
    return ""
  end

  local lines = {}
  local first = math.max(1, #job.events - 5)
  for i = first, #job.events do
    local event = job.events[i]
    local phase = event.phase or event.status or "event"
    local progress = event.progress ~= nil and (" " .. tostring(event.progress) .. "%") or ""
    local message = event.message or ""
    lines[#lines + 1] = phase .. progress .. " - " .. message
  end

  return table.concat(lines, "\n")
end

local function set_status(text, job)
  print("Codex Bridge: " .. text)
  if status_dialog ~= nil then
    pcall(function()
      status_dialog:modify{ id = "status", text = text }
    end)
    if job ~= nil then
      pcall(function()
        status_dialog:modify{ id = "jobId", text = job.id or "-" }
      end)
      pcall(function()
        status_dialog:modify{ id = "progress", text = tostring(job.progress or 0) .. "%" }
      end)
      pcall(function()
        status_dialog:modify{ id = "log", text = last_events_text(job) }
      end)
    end
  end
end

local function color_to_hex(color)
  return string.format("#%02X%02X%02X", color.red, color.green, color.blue)
end

local function palette_context(sprite)
  local colors = {}
  if sprite == nil or sprite.palettes == nil or sprite.palettes[1] == nil then
    return colors
  end

  local palette = sprite.palettes[1]
  local limit = math.min(#palette, 64)
  for i = 0, limit - 1 do
    local ok, color = pcall(function()
      return palette:getColor(i)
    end)
    if ok and color ~= nil and color.alpha > 0 then
      colors[#colors + 1] = color_to_hex(color)
    end
  end

  return colors
end

local function selection_context(sprite)
  if sprite == nil or sprite.selection == nil then
    return nil
  end

  local ok, bounds = pcall(function()
    return sprite.selection.bounds
  end)

  if not ok or bounds == nil or bounds.width == nil or bounds.height == nil or bounds.width <= 0 or bounds.height <= 0 then
    return nil
  end

  return {
    x = bounds.x,
    y = bounds.y,
    width = bounds.width,
    height = bounds.height
  }
end

local function sprite_info()
  local sprite = app.sprite
  if sprite == nil then
    return nil, "no_active_sprite"
  end

  local layers = {}
  for i, layer in ipairs(sprite.layers) do
    layers[i] = {
      name = layer.name,
      isVisible = layer.isVisible,
      isEditable = layer.isEditable,
      isImage = layer.isImage,
      isGroup = layer.isGroup,
      isTilemap = layer.isTilemap
    }
  end

  return {
    filename = sprite.filename,
    width = sprite.width,
    height = sprite.height,
    colorMode = tostring(sprite.colorMode),
    frames = #sprite.frames,
    palette = palette_context(sprite),
    selection = selection_context(sprite),
    layers = layers
  }, nil
end

local function active_cel_info()
  local cel = app.cel
  if cel == nil then
    return nil, "no_active_cel"
  end

  return {
    frameNumber = cel.frame.frameNumber,
    layerName = cel.layer.name,
    x = cel.position.x,
    y = cel.position.y,
    width = cel.image.width,
    height = cel.image.height,
    opacity = cel.opacity
  }, nil
end

local function export_png(params)
  local sprite = app.sprite
  if sprite == nil then
    return nil, "no_active_sprite"
  end
  if params == nil or params.path == nil or params.path == "" then
    return nil, "missing_path"
  end

  sprite:saveCopyAs(params.path)
  return { path = params.path }, nil
end

local function new_sprite(params)
  params = params or {}
  local width = tonumber(params.width) or 32
  local height = tonumber(params.height) or 32

  if width < 1 or height < 1 then
    return nil, "invalid_size"
  end

  local sprite = Sprite(width, height)
  app.sprite = sprite
  return {
    width = sprite.width,
    height = sprite.height
  }, nil
end

local function set_pixel(params)
  local cel = app.cel
  if cel == nil then
    return nil, "no_active_cel"
  end

  local x = tonumber(params and params.x)
  local y = tonumber(params and params.y)
  local color = tonumber(params and params.color)

  if x == nil or y == nil or color == nil then
    return nil, "missing_x_y_or_color"
  end
  if x < 0 or y < 0 or x >= cel.image.width or y >= cel.image.height then
    return nil, "pixel_out_of_bounds"
  end

  cel.image:drawPixel(x, y, color)
  app.refresh()
  return { x = x, y = y, color = color }, nil
end

local function find_layer(sprite, name)
  for _, layer in ipairs(sprite.layers) do
    if layer.name == name then
      return layer
    end
  end
  return nil
end

local function ensure_frame_count(sprite, count)
  while #sprite.frames < count do
    sprite:newEmptyFrame(#sprite.frames + 1)
  end
end

local function animation_import_frames(params)
  if params == nil then
    return nil, "missing_params"
  end
  if params.frames == nil or #params.frames == 0 then
    return nil, "missing_frames"
  end

  local width = tonumber(params.width) or 64
  local height = tonumber(params.height) or 64
  local duration = (tonumber(params.durationMs) or 100) / 1000
  local layer_name = params.layerName or "AI Generated"
  local tag_name = params.tagName or "AI animation"
  local sprite = app.sprite

  if sprite == nil then
    sprite = Sprite(width, height)
    app.sprite = sprite
  end

  app.transaction("Import Codex animation", function()
    ensure_frame_count(sprite, #params.frames)

    local layer = find_layer(sprite, layer_name)
    if layer == nil then
      layer = sprite:newLayer()
      layer.name = layer_name
    end

    for i, frame_path in ipairs(params.frames) do
      local frame = sprite.frames[i]
      frame.duration = duration

      local existing = layer:cel(frame)
      if existing ~= nil then
        sprite:deleteCel(existing)
      end

      local image = Image{ fromFile = frame_path }
      local x = math.floor((sprite.width - image.width) / 2)
      local y = math.floor((sprite.height - image.height) / 2)
      sprite:newCel(layer, frame, image, Point(x, y))
    end

    pcall(function()
      sprite:deleteTag(tag_name)
    end)

    local tag = sprite:newTag(1, #params.frames)
    tag.name = tag_name
  end)

  app.refresh()
  return {
    jobId = params.jobId,
    frames = #params.frames,
    layerName = layer_name,
    tagName = tag_name
  }, nil
end

local handlers = {
  ["ping"] = function()
    return { pong = true }, nil
  end,
  ["sprite.info"] = function()
    return sprite_info()
  end,
  ["cel.info"] = function()
    return active_cel_info()
  end,
  ["sprite.export_png"] = export_png,
  ["sprite.new"] = new_sprite,
  ["cel.set_pixel"] = set_pixel,
  ["animation.import_frames"] = animation_import_frames
}

local function handle_command(msg)
  local handler = handlers[msg.command]
  if handler == nil then
    respond(msg.id, false, nil, "unknown_command")
    return
  end

  local ran, result, err = pcall(handler, msg.params or {})
  if not ran then
    respond(msg.id, false, nil, result)
    return
  end

  if err ~= nil then
    respond(msg.id, false, nil, err)
    return
  end

  respond(msg.id, true, result, nil)
end

local function handle_job_status(job)
  if job == nil then
    return
  end

  local text = job.status or "unknown"
  if job.phase ~= nil then
    text = text .. " / " .. job.phase
  end
  if job.message ~= nil then
    text = text .. " - " .. job.message
  end
  if job.error ~= nil then
    text = text .. " (" .. job.error .. ")"
  end

  latest_job_id = job.id or latest_job_id
  set_status(text, job)
end

local function handle_text(data)
  local ok, msg = pcall(json.decode, data)
  if not ok or type(msg) ~= "table" then
    respond(nil, false, nil, "invalid_json")
    return
  end

  if msg.type == "command" or msg.command ~= nil then
    handle_command(msg)
  elseif msg.type == "job.status" then
    handle_job_status(msg.job)
  elseif msg.type == "job.created" then
    latest_job_id = msg.job and msg.job.id or latest_job_id
    handle_job_status(msg.job)
  elseif msg.type == "job.create_failed" then
    set_status("failed - " .. (msg.error or "job_create_failed"))
  end
end

local function connect()
  local url = plugin_ref.preferences.url or "http://127.0.0.1:8787"

  ws = WebSocket{
    url = url,
    deflate = false,
    minreconnectwait = 1,
    maxreconnectwait = 5,
    onreceive = function(messageType, data)
      if messageType == WebSocketMessageType.OPEN then
        ws:sendText(json.encode({
          type = "hello",
          client = "aseprite",
          version = "0.2.0"
        }))
        set_status("connected")
      elseif messageType == WebSocketMessageType.TEXT then
        handle_text(data)
      elseif messageType == WebSocketMessageType.CLOSE then
        set_status("disconnected")
      end
    end
  }
  ws:connect()
end

local function build_job_request(data)
  local sprite = app.sprite
  local width = tonumber(data.width)
  local height = tonumber(data.height)

  if sprite ~= nil then
    width = width or sprite.width
    height = height or sprite.height
  end

  width = width or 64
  height = height or 64

  return {
    prompt = data.prompt,
    assetType = data.assetType,
    action = data.action,
    view = data.view,
    frames = tonumber(data.frames) or 5,
    durationMs = tonumber(data.durationMs) or 100,
    canvas = {
      width = width,
      height = height
    },
    palette = palette_context(sprite),
    selection = selection_context(sprite),
    active = sprite ~= nil and {
      filename = sprite.filename,
      frame = app.frame and app.frame.frameNumber or 1,
      layer = app.layer and app.layer.name or nil
    } or nil,
    import = {
      mode = "new_layer_animation",
      layerName = data.layerName or "AI Generated"
    }
  }
end

local function show_generate_animation()
  if ws == nil then
    connect()
  end

  local sprite = app.sprite
  local default_width = sprite ~= nil and sprite.width or 64
  local default_height = sprite ~= nil and sprite.height or 64

  local dlg = Dialog("Generate Animation")
  dlg:entry{ id = "prompt", label = "Prompt", text = "", focus = true }
  dlg:combobox{
    id = "assetType",
    label = "Asset",
    option = "creature",
    options = { "player", "npc", "creature", "character", "spell", "projectile", "impact", "prop", "summon", "fx" }
  }
  dlg:combobox{
    id = "action",
    label = "Action",
    option = "idle",
    options = { "single", "idle", "cast", "attack", "hurt", "combat", "walk", "run", "hover", "charge", "projectile", "impact", "explode", "death" }
  }
  dlg:combobox{
    id = "view",
    label = "View",
    option = "3/4",
    options = { "topdown", "side", "3/4" }
  }
  dlg:number{ id = "frames", label = "Frames", text = "5", decimals = 0 }
  dlg:number{ id = "durationMs", label = "Duration ms", text = "100", decimals = 0 }
  dlg:number{ id = "width", label = "Width", text = tostring(default_width), decimals = 0 }
  dlg:number{ id = "height", label = "Height", text = tostring(default_height), decimals = 0 }
  dlg:entry{ id = "layerName", label = "Layer", text = "AI Generated" }
  dlg:label{ id = "jobId", label = "Job", text = "-" }
  dlg:label{ id = "progress", label = "Progress", text = "0%" }
  dlg:label{ id = "status", label = "Status", text = "ready" }
  dlg:label{ id = "log", label = "Log", text = "" }
  dlg:button{
    id = "generate",
    text = "Generate",
    onclick = function()
      local request = build_job_request(dlg.data)
      local id = next_request_id()
      status_dialog = dlg
      set_status("queued")
      send_message({
        type = "job.create",
        id = id,
        request = request
      })
    end
  }
  dlg:button{ id = "close", text = "Close" }
  status_dialog = dlg
  dlg:show{ wait = false }
end

local function show_settings()
  local dlg = Dialog("Codex Bridge")
  dlg:entry{
    id = "url",
    label = "Bridge URL",
    text = plugin_ref.preferences.url or "http://127.0.0.1:8787"
  }
  dlg:button{
    id = "save",
    text = "Save",
    onclick = function()
      local data = dlg.data
      plugin_ref.preferences.url = data.url
      dlg:close()
    end
  }
  dlg:button{
    id = "cancel",
    text = "Cancel"
  }
  dlg:show()
end

function init(plugin)
  plugin_ref = plugin
  plugin.preferences.url = plugin.preferences.url or "http://127.0.0.1:8787"

  plugin:newMenuGroup{
    id = "codex_bridge_group",
    title = "Codex Bridge",
    group = "file_scripts"
  }

  plugin:newCommand{
    id = "CodexBridgeGenerateAnimation",
    title = "Generate Animation",
    group = "codex_bridge_group",
    onclick = show_generate_animation
  }

  plugin:newCommand{
    id = "CodexBridgeConnect",
    title = "Connect",
    group = "codex_bridge_group",
    onclick = connect
  }

  plugin:newCommand{
    id = "CodexBridgeSettings",
    title = "Settings",
    group = "codex_bridge_group",
    onclick = show_settings
  }

  connect()
end

function exit(plugin)
  if ws ~= nil then
    ws:close()
    ws = nil
  end
end
