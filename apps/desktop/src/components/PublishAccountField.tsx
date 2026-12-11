import { useEffect, useRef, useState } from "react";
import { Button, Select } from "antd";
import { QrCode } from "lucide-react";
import {
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { ServiceRequestError } from "@keagent/api-client";
import {
  publishPlatformLabels,
  type DouyinAccount,
  type PublishPlatform,
} from "@keagent/shared-types";
import { douyinApi, douyinDesktop, publishingMessage } from "../lib/douyin";

export function usePublishLoginChecks(
  platforms: PublishPlatform[],
  session: string,
  deviceId?: string,
) {
  const client = useQueryClient();
  const checks = useQueries({
    queries: platforms.map((platform) => ({
      queryKey: ["publish-login-check", session, deviceId, platform],
      queryFn: async () => {
        if (!deviceId) throw Error("未能连接本机发布服务，请稍后重试");
        const { items } = await client.fetchQuery({
          queryKey: ["douyin", "accounts"],
          queryFn: douyinApi.accounts,
          staleTime: 0,
        });
        const bound = items.find(
          (a) =>
            !a.unboundAt &&
            a.deviceId === deviceId &&
            (a.platform ?? "douyin") === platform,
        );
        if (!bound) return null;
        let checked: DouyinAccount;
        try {
          checked = await douyinDesktop<DouyinAccount>("account.check", {
            accountId: bound.id,
            purpose: "publish",
          });
        } catch (error) {
          if (
            error instanceof ServiceRequestError &&
            error.code === "LOGIN_REQUIRED"
          )
            return { ...bound, loginStatus: "logged_out" };
          throw error;
        }
        if (!checked || checked.id !== bound.id)
          throw Error("未能确认发布账号，请重新检查");
        return checked;
      },
      staleTime: Infinity,
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  });
  return (platform: PublishPlatform) => checks[platforms.indexOf(platform)];
}

type Check = UseQueryResult<DouyinAccount | null>;
export function verifiedAccount(check?: Check) {
  return check?.isSuccess &&
    !check.isFetching &&
    check.data?.loginStatus === "logged_in"
    ? check.data
    : undefined;
}

export function PublishAccountField({
  platform,
  check,
  disabled,
  value,
  onChange,
  id,
  "aria-label": label,
}: {
  platform: PublishPlatform;
  check?: Check;
  disabled?: boolean;
  value?: string;
  onChange?: (id: string) => void;
  id?: string;
  "aria-label"?: string;
}) {
  const [opening, setOpening] = useState(false);
  const [loginError, setLoginError] = useState("");
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const verified = verifiedAccount(check);
  const quota = useQuery({
    queryKey: ["douyin", "publish-quota", platform, value],
    queryFn: () => douyinApi.publishQuota(value!),
    enabled: !!value && verified?.id === value,
    refetchInterval: 60_000,
    retry: false,
  });
  const checking = check?.isPending || check?.isFetching;
  const account = check?.data;
  const platformName = publishPlatformLabels[platform];
  const needsLogin =
    check?.isSuccess &&
    (!account ||
      ["expired", "logged_out", "verification_required"].includes(
        account.loginStatus,
      ));
  async function login() {
    if (!check || opening) return;
    setOpening(true);
    setLoginError("");
    let scannedId: string | undefined;
    try {
      const result = await douyinDesktop<{ id?: string }>(account ? "account.open" : "account.add", {
        platform,
        accountId: account?.id,
        waitForLogin: true,
      });
      scannedId = account?.id ?? result?.id;
    } catch (err) {
      if (mounted.current)
        setLoginError(
          err instanceof ServiceRequestError && err.code === "LOGIN_REQUIRED"
            ? "登录尚未完成，可以再次登录。"
            : publishingMessage(err, platform),
        );
    } finally {
      if (mounted.current) {
        const refreshed = verifiedAccount(await check.refetch());
        if (mounted.current) {
          setOpening(false);
          if (refreshed && refreshed.id === scannedId) onChange?.(refreshed.id);
        }
      }
    }
  }
  return (
    <>
      <Select
        id={id}
        aria-label={label}
        style={{ width: "100%" }}
        value={verified?.id === value ? value : undefined}
        disabled={disabled || !verified}
        loading={checking}
        placeholder={
          checking ? "正在检查登录状态…" : "请选择" + platformName + "账号"
        }
        onChange={onChange}
        options={verified ? [{ value: verified.id, label: verified.name }] : []}
      />
      {verified && value === verified.id && quota.data?.limit && (
        <div className="publish-config-account-link" role="status">
          每小时最多成功提交 {quota.data.limit} 条。
          {quota.data.retryAt && quota.data.retryAt > Date.now()
            ? "当前名额已满，预计 " +
              new Date(quota.data.retryAt).toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              }) +
              " 可继续提交。"
            : "超出的作品自动排队。"}
        </div>
      )}
      {check && !checking && !verified && (
        <div className="publish-config-account-link" role="status">
          {needsLogin ? (
            <div className="publish-config-login">
              <span>
                {opening
                  ? "请在登录窗口完成操作"
                  : account?.loginStatus === "verification_required"
                    ? "账号需要验证"
                    : account
                      ? "登录已失效"
                      : "本机尚未登录"}
              </span>
              <Button
                type="primary"
                size="large"
                block
                icon={<QrCode size={20} aria-hidden="true" />}
                loading={opening}
                disabled={disabled}
                onClick={() => void login()}
              >
                {platform === "channels" ? "去微信扫码登录" : "去登录抖音"}
              </Button>
            </div>
          ) : (
            <>
              <span>
                {check.error
                  ? publishingMessage(check.error, platform)
                  : "暂时无法确认登录状态"}
              </span>{" "}
              <Button
                size="small"
                disabled={disabled}
                onClick={() => {
                  setLoginError("");
                  void check.refetch();
                }}
              >
                重新检查
              </Button>
            </>
          )}
          {loginError && <div>{loginError}</div>}
        </div>
      )}
    </>
  );
}
