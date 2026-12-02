import { Alert } from "antd";
import type { DouyinDesktopState } from "@keagent/shared-types";
import { useDouyinDesktop } from "../lib/douyin";

export function DesktopDouyinVerificationNotice() {
  const { data } = useDouyinDesktop(false);
  return <DouyinVerificationNotice waits={data?.douyinVerificationWaits} />;
}

export default function DouyinVerificationNotice({
  waits,
}: {
  waits: DouyinDesktopState["douyinVerificationWaits"];
}) {
  return waits?.map(({ accountId, expiresAt }) => (
    <Alert
      key={accountId}
      role="alert"
      type="warning"
      showIcon
      title="抖音发布正在等待人工验证"
      description={`请在 ${new Date(expiresAt).toLocaleTimeString("zh-CN", { hour12: false })} 前，到已打开的抖音浏览器输入短信验证码或按页面提示完成验证。完成后会自动继续，请勿再次点击发布。`}
    />
  ));
}
