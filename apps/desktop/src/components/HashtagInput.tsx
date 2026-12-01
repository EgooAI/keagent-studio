import { useContext, useEffect, useState } from "react";
import { Select, Space, Button, Dropdown } from "antd";
import { normalizeHashtags } from "@keagent/shared-types";
import { OwnerContext } from "../lib/owner";
import { recentHashtags, forgetHashtag } from "../lib/hashtagHistory";

export function HashtagInput({
  value = [],
  onChange,
  disabled,
  id,
  label,
}: {
  value?: string[];
  onChange?: (tags: string[]) => void;
  disabled?: boolean;
  id?: string;
  label?: string;
}) {
  const owner = useContext(OwnerContext);
  const [recent, setRecent] = useState(() => recentHashtags(owner));
  useEffect(() => {
    const refresh = () => setRecent(recentHashtags(owner));
    refresh();
    window.addEventListener("keagent:hashtags", refresh);
    return () => window.removeEventListener("keagent:hashtags", refresh);
  }, [owner]);
  const change = (tags: string[]) => onChange?.(normalizeHashtags(tags));
  return (
    <div>
      <Select
        id={id}
        aria-label={label}
        disabled={disabled}
        style={{ width: "100%" }}
        mode="tags"
        value={value}
        onChange={change}
        options={recent.map((t) => ({ value: t, label: t }))}
        tokenSeparators={[" ", ",", "，", "、"]}
        placeholder="直接输入话题回车，支持粘贴 #话题1#话题2 自动拆分"
      />
      {!!recent.length && (
        <Space wrap size="small">
          <small>最近常用</small>
          {recent.slice(0, 8).map((t) => (
            <Button
              size="small"
              key={t}
              disabled={disabled || value.includes(t)}
              onClick={() => change([...value, t])}
            >
              {t}
            </Button>
          ))}
          <Dropdown
            trigger={["click"]}
            menu={{
              items: recent.map((t) => ({ key: t, label: "删除 " + t })),
              onClick: ({ key }) => forgetHashtag(owner, key),
            }}
          >
            <Button type="link" size="small" disabled={disabled}>
              管理历史话题
            </Button>
          </Dropdown>
        </Space>
      )}
    </div>
  );
}
