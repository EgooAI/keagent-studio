import { useEffect, useRef, useState } from "react";
import { Alert, Button, Form, Input, Space } from "antd";
import { authRequest } from "@keagent/api-client";

export function PhoneVerification({
  purpose,
  bound,
  onDone,
}: {
  purpose: "login" | "bind" | "password";
  bound?: string;
  onDone: () => void;
}) {
  const [form] = Form.useForm(),
    [challenge, setChallenge] = useState(""),
    [wait, setWait] = useState(0),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  async function send() {
    try {
      const values = await form.validateFields(
        purpose === "bind"
          ? ["phone", "password"]
          : purpose === "login"
            ? ["phone"]
            : [],
      );
      setBusy(true);
      setError("");
      const result = await authRequest<{ challengeId: string }>("phone.send", [
        { purpose, ...values },
      ]);
      if (active.current) {
        setChallenge(result.challengeId);
        setWait(60);
        form.setFieldValue("code", "");
      }
    } catch (e) {
      if (active.current && e instanceof Error) setError(e.message);
    } finally {
      if (active.current) setBusy(false);
    }
  }
  return (
    <Form
      form={form}
      layout="vertical"
      requiredMark={false}
      disabled={busy}
      onValuesChange={(changed) => {
        if ("phone" in changed || "password" in changed) setChallenge("");
      }}
      onFinish={async (values) => {
        if (!challenge) {
          setError("请先获取验证码");
          return;
        }
        setBusy(true);
        setError("");
        try {
          await authRequest(
            purpose === "login" ? "phone.login" : "phone.verify",
            [
              {
                purpose,
                challengeId: challenge,
                code: values.code,
                ...(purpose === "password"
                  ? { newPassword: values.newPassword }
                  : {}),
              },
            ],
          );
          if (active.current) onDone();
        } catch (e) {
          if (active.current)
            setError(e instanceof Error ? e.message : "验证失败");
        } finally {
          if (active.current) setBusy(false);
        }
      }}
    >
      {purpose === "login" && (
        <p>验证已绑定的手机号即可进入原账号，登录后可在个人面板修改密码。</p>
      )}
      {purpose === "password" ? (
        <p>
          验证码将发送至 <strong>{bound}</strong>
        </p>
      ) : (
        <Form.Item
          name="phone"
          label="手机号"
          rules={[
            {
              required: true,
              pattern: /^1[3-9]\d{9}$/,
              message: "请输入 11 位手机号",
            },
          ]}
        >
          <Input type="tel" maxLength={11} autoComplete="tel-national" />
        </Form.Item>
      )}
      {purpose === "bind" && (
        <Form.Item
          name="password"
          label="当前账号密码"
          rules={[{ required: true, message: "请输入当前密码" }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
      )}
      <Space align="start">
        <Form.Item
          name="code"
          label="短信验证码"
          rules={[
            {
              required: true,
              pattern: /^\d{6}$/,
              message: "请输入 6 位验证码",
            },
          ]}
        >
          <Input
            inputMode="numeric"
            maxLength={6}
            autoComplete="one-time-code"
          />
        </Form.Item>
        <Button
          style={{ marginTop: 30 }}
          disabled={wait > 0 || busy}
          onClick={() => void send()}
        >
          {wait ? wait + " 秒后重发" : "获取验证码"}
        </Button>
      </Space>
      {purpose === "password" && (
        <>
          <Form.Item
            name="newPassword"
            label="新密码"
            rules={[
              {
                required: true,
                min: 8,
                max: 128,
                message: "密码需为 8–128 个字符",
              },
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            name="confirm"
            label="确认新密码"
            dependencies={["newPassword"]}
            rules={[
              { required: true, message: "请再次输入新密码" },
              ({ getFieldValue }) => ({
                validator: (_, v) =>
                  v === getFieldValue("newPassword")
                    ? Promise.resolve()
                    : Promise.reject(Error("两次密码不一致")),
              }),
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </>
      )}
      {error && <Alert type="error" showIcon title={error} />}
      <Button
        type="primary"
        block
        htmlType="submit"
        loading={busy}
        disabled={!challenge}
      >
        {purpose === "login"
          ? "手机号登录"
          : purpose === "bind"
            ? "确认绑定"
            : "修改密码并重新登录"}
      </Button>
    </Form>
  );
}
