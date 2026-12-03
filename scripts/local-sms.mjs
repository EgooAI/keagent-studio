// Development-only SMS inbox. Codes live in memory on the loopback interface.
import http from "node:http";
import { pathToFileURL } from "node:url";
export function localSmsServer() {
  const messages = new Map();
  return http.createServer((req, res) => {
    const host = req.headers.host || "";
    if (
      !/^127\.0\.0\.1:\d+$/.test(host) ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    ) {
      res.writeHead(403);
      return res.end();
    }
    for (const [id, row] of messages)
      if (row.expires < Date.now()) messages.delete(id);
    const params = new URL(req.url, "http://" + host).searchParams;
    const outId = params.get("OutId"),
      phone = params.get("PhoneNumbers");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && !params.size) {
      res.setHeader("Content-Type", "text/html;charset=utf-8");
      const items = Array.from(messages.values())
        .reverse()
        .map(
          (r) =>
            "<li>" +
            r.phone.slice(0, 3) +
            "****" +
            r.phone.slice(-4) +
            " · " +
            { login: "登录", bind: "绑定", password: "改密" }[r.purpose] +
            " · <b>" +
            r.code +
            "</b></li>",
        )
        .join("");
      return res.end(
        '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="4"><title>本机短信收件箱</title><h1>本机短信收件箱</h1><p>验证码仅用于本机测试，5 分钟有效。</p><ul>' +
          items +
          "</ul>",
      );
    }
    if (
      !/^[0-9a-f-]{36}$/.test(outId || "") ||
      !/^1\d{10}$/.test(phone || "")
    ) {
      res.writeHead(400);
      return res.end();
    }
    const action = req.headers["x-acs-action"] || params.get("Action");
    if (action !== "SendSms") {
      res.writeHead(404);
      return res.end();
    }
    const purpose = params.get("TemplateCode");
    let payload;
    try {
      payload = JSON.parse(params.get("TemplateParam"));
    } catch {
      res.writeHead(400);
      return res.end();
    }
    if (
      !["login", "bind", "password"].includes(purpose) ||
      typeof payload?.code !== "string" ||
      !/^\d{6}$/.test(payload.code) ||
      Object.keys(payload).length !== 1
    ) {
      res.writeHead(400);
      return res.end();
    }
    messages.set(outId, {
      phone,
      purpose,
      code: payload.code,
      expires: Date.now() + 300000,
    });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ Code: "OK", RequestId: outId }));
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  localSmsServer().listen(
    Number(process.env.KEAGENT_LOCAL_SMS_PORT || 18082),
    "127.0.0.1",
  );
}
