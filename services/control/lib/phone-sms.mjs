import Dypns, {
  SendSmsVerifyCodeRequest,
  CheckSmsVerifyCodeRequest,
} from "@alicloud/dypnsapi20170525";
import { Config } from "@alicloud/openapi-client";
import { APIError } from "better-auth/api";

const unavailable = () =>
  new APIError("SERVICE_UNAVAILABLE", {
    message: "短信认证服务暂不可用，请稍后重试",
  });
function configuration(purpose) {
  const testPort = process.env.KEAGENT_LOCAL_SMS_PORT;
  if (testPort) {
    const loopback = (value) =>
      ["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname);
    if (
      process.env.NODE_ENV === "production" ||
      !loopback(process.env.BETTER_AUTH_URL) ||
      !loopback(process.env.DATABASE_URL) ||
      !/^\d+$/.test(testPort) ||
      +testPort > 65535
    )
      throw unavailable();
    return {
      config: {
        endpoint: "127.0.0.1:" + testPort,
        protocol: "http",
        accessKeyId: "local",
        accessKeySecret: "local",
      },
      sign: "本地测试",
      template: purpose,
    };
  }
  const env = process.env,
    template = env["ALIYUN_SMS_TEMPLATE_" + purpose.toUpperCase()];
  if (
    !template ||
    !env.ALIYUN_SMS_SIGN_NAME ||
    !env.ALIYUN_SMS_ACCESS_KEY_ID ||
    !env.ALIYUN_SMS_ACCESS_KEY_SECRET
  )
    throw new APIError("SERVICE_UNAVAILABLE", {
      message: "短信认证尚未配置，请联系管理员",
    });
  return {
    config: {
      endpoint: "dypnsapi.aliyuncs.com",
      accessKeyId: env.ALIYUN_SMS_ACCESS_KEY_ID,
      accessKeySecret: env.ALIYUN_SMS_ACCESS_KEY_SECRET,
    },
    sign: env.ALIYUN_SMS_SIGN_NAME,
    template,
  };
}
export async function callPhoneSms(purpose, phone, outId, code) {
  const { config, sign, template } = configuration(purpose);
  const Client = Dypns.default || Dypns;
  const client = new Client(
    new Config({ ...config, connectTimeout: 5000, readTimeout: 8000 }),
  );
  const common = { countryCode: "86", phoneNumber: phone, outId };
  try {
    if (code === undefined) {
      const { body } = await client.sendSmsVerifyCode(
        new SendSmsVerifyCodeRequest({
          ...common,
          signName: sign,
          templateCode: template,
          templateParam: JSON.stringify({ code: "##code##", min: "5" }),
          codeType: 1,
          codeLength: 6,
          validTime: 300,
          duplicatePolicy: 1,
          interval: 60,
          returnVerifyCode: true,
        }),
      );
      if (
        body?.code !== "OK" ||
        !body?.success ||
        !/^\d{6}$/.test(body.model?.verifyCode || "")
      )
        throw unavailable();
      return body.model.verifyCode;
    }
    const { body } = await client.checkSmsVerifyCode(
      new CheckSmsVerifyCodeRequest({
        ...common,
        verifyCode: code,
        caseAuthPolicy: 1,
      }),
    );
    if (body?.code !== "OK") throw unavailable();
    return body.model?.verifyResult === "PASS" && body.model.outId === outId;
  } catch {
    throw unavailable();
  }
}
