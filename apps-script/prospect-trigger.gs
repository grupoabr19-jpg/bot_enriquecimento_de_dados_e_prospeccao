function iniciarProspeccao() {
  return chamarBotRender_("/run", "post", 202);
}

function consultarProspeccao() {
  return chamarBotRender_("/status", "get", 200);
}

function chamarBotRender_(path, method, expectedStatus) {
  const properties = PropertiesService.getScriptProperties();
  const baseUrl = properties.getProperty("RENDER_BASE_URL");
  const token = properties.getProperty("BOT_TRIGGER_TOKEN");

  if (!baseUrl || !token) {
    throw new Error("Configure RENDER_BASE_URL e BOT_TRIGGER_TOKEN nas Script Properties.");
  }

  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(normalizedBaseUrl)) {
    throw new Error("RENDER_BASE_URL precisa começar com https://.");
  }

  const response = UrlFetchApp.fetch(normalizedBaseUrl + path, {
    method: method,
    headers: {
      Authorization: "Bearer " + token,
    },
    muteHttpExceptions: true,
  });

  const status = response.getResponseCode();
  const body = response.getContentText();
  if (status !== expectedStatus) {
    throw new Error("Falha na chamada ao bot (" + status + "): " + body);
  }

  const result = JSON.parse(body);
  Logger.log(JSON.stringify(result));
  return result;
}
