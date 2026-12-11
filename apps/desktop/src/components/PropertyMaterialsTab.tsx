import { useEffect, useMemo, useState, type ReactNode } from "react";
import { App, Button, Form, Input, Modal, Segmented } from "antd";
import {
  ChevronLeft,
  ChevronRight,
  Expand,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type { PropertyMaterialCategory } from "@keagent/shared-types";
import {
  imageProgressText,
  type ImageReport,
  type ListingImageProgress,
} from "../lib/beikeMaterials";
import { PreviewImage } from "./MediaPreview";
import "./property-materials.css";

export interface PropertyMaterialItem {
  id?: string;
  url?: string;
  room: string;
  description?: string;
  category: PropertyMaterialCategory;
  editable?: boolean;
  communityPhoto?: boolean;
}

type MaterialFilterKey = "all" | PropertyMaterialCategory;

const QUICK_NAME_PRESETS: Record<PropertyMaterialCategory, string[]> = {
  panorama: ["客厅", "主卧", "次卧", "餐厅", "厨房", "卫生间", "阳台", "书房"],
  floorplan: ["主力户型图", "平面动线图", "分层户型图", "改造参考图"],
  photo: [
    "小区外景",
    "园林绿化",
    "阳台视野",
    "客厅采光",
    "主卧实拍",
    "厨房细节",
    "外立面",
  ],
};

function MaterialCard({
  item,
  aspectClass,
  busy,
  onPreview,
  onEdit,
  onDelete,
}: {
  item: PropertyMaterialItem;
  aspectClass: string;
  busy?: boolean;
  onPreview: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const canManage = Boolean(item.editable && item.id);
  return (
    <li className="property-material-item">
      <div className={`property-material-frame ${aspectClass}`}>
        {item.url ? (
          <button
            type="button"
            className="property-material-preview-trigger"
            onClick={onPreview}
            aria-label={`查看 ${item.room} 大图`}
          >
            <PreviewImage
              key={item.url}
              src={item.url}
              alt={item.room}
              loading="lazy"
            />
          </button>
        ) : (
          <span
            className="property-material-missing"
            role="img"
            aria-label={`${item.room}，预览不可用`}
          >
            预览不可用
          </span>
        )}
        <div className="property-material-item-toolbar">
          {item.url && (
            <button
              type="button"
              className="property-material-icon-btn"
              onClick={onPreview}
              title="放大查看"
              aria-label={`放大查看 ${item.room}`}
            >
              <Expand size={15} aria-hidden="true" />
            </button>
          )}
          {canManage && onEdit && (
            <button
              type="button"
              data-diag="ui.PropertiesPage.编辑素材信息"
              className="property-material-icon-btn"
              disabled={busy}
              onClick={onEdit}
              title="编辑名称与备注"
              aria-label={`编辑 ${item.room}`}
            >
              <Pencil size={15} aria-hidden="true" />
            </button>
          )}
          {canManage && onDelete && (
            <button
              type="button"
              data-diag="ui.PropertiesPage.删除素材"
              className="property-material-icon-btn is-danger"
              disabled={busy}
              onClick={onDelete}
              title="删除此素材"
              aria-label={`删除 ${item.room}`}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <div className="property-material-caption">
        <strong title={item.room}>{item.room}</strong>
        {item.description && <p title={item.description}>{item.description}</p>}
      </div>
    </li>
  );
}

export function PropertyMaterialsTab({
  panoramas,
  floorplans,
  photos,
  vrFragments = [],
  panoramaActions,
  listingAction,
  imageReport,
  imageProgress,
  canUploadSupplementary = false,
  busy = false,
  addingFloorplan = false,
  addingPhoto = false,
  onAddFloorplan,
  onAddPhoto,
  onUpdateMaterial,
  onRemoveMaterial,
  fallbackFooterActions,
  note,
  readFeedback,
}: {
  panoramas: PropertyMaterialItem[];
  floorplans: PropertyMaterialItem[];
  photos: PropertyMaterialItem[];
  vrFragments?: { index: number; face: string; url: string }[];
  panoramaActions?: ReactNode;
  listingAction?: ReactNode;
  imageReport?: ImageReport;
  imageProgress?: ListingImageProgress;
  canUploadSupplementary?: boolean;
  busy?: boolean;
  addingFloorplan?: boolean;
  addingPhoto?: boolean;
  onAddFloorplan?: () => void;
  onAddPhoto?: () => void;
  onUpdateMaterial?: (input: {
    id: string;
    room: string;
    description: string;
    category?: "floorplan" | "photo";
  }) => Promise<void>;
  onRemoveMaterial?: (item: PropertyMaterialItem) => Promise<void>;
  fallbackFooterActions?: ReactNode;
  note?: ReactNode;
  readFeedback?: ReactNode;
}) {
  const { modal } = App.useApp();
  const [filter, setFilter] = useState<MaterialFilterKey>("all");
  const [previewState, setPreviewState] = useState<{
    category: PropertyMaterialCategory;
    index: number;
  } | null>(null);
  const [editingItem, setEditingItem] = useState<PropertyMaterialItem | null>(
    null,
  );
  const [editRoom, setEditRoom] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editCategory, setEditCategory] = useState<"floorplan" | "photo">(
    "floorplan",
  );
  const [editError, setEditError] = useState<string>();
  const [savingEdit, setSavingEdit] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const totalCount = panoramas.length + floorplans.length + photos.length;
  const hasAnyAssets = totalCount > 0 || vrFragments.length > 0;

  const previewList = useMemo(() => {
    if (!previewState) return [];
    if (previewState.category === "panorama") return panoramas;
    if (previewState.category === "floorplan") return floorplans;
    return photos;
  }, [floorplans, panoramas, photos, previewState]);

  const activePreviewItem = previewState
    ? previewList[previewState.index]
    : undefined;

  useEffect(() => {
    if (previewState && !activePreviewItem) {
      setPreviewState(null);
    }
  }, [activePreviewItem, previewState]);

  function openEditModal(item: PropertyMaterialItem) {
    setEditingItem(item);
    setEditRoom(item.room);
    setEditDescription(item.description ?? "");
    if (item.category === "floorplan" || item.category === "photo") {
      setEditCategory(item.category);
    }
    setEditError(undefined);
  }

  function confirmRemove(item: PropertyMaterialItem) {
    if (!item.id || !onRemoveMaterial) return;
    modal.confirm({
      title: `确认删除「${item.room}」？`,
      content:
        "删除后该素材将不再用于这套房源后续的视频创作，已生成的历史视频不受影响。",
      okText: "确认删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        if (!item.id) return;
        setRemovingId(item.id);
        try {
          await onRemoveMaterial(item);
        } finally {
          setRemovingId(null);
        }
      },
    });
  }

  async function handleSaveEdit() {
    if (!editingItem?.id || !onUpdateMaterial) return;
    const trimmedRoom = editRoom.trim();
    if (!trimmedRoom || [...trimmedRoom].length > 80) {
      setEditError("素材名称需为 1–80 个字");
      return;
    }
    const trimmedDesc = editDescription.trim();
    if ([...trimmedDesc].length > 300) {
      setEditError("补充备注不能超过 300 个字");
      return;
    }
    setSavingEdit(true);
    setEditError(undefined);
    try {
      await onUpdateMaterial({
        id: editingItem.id,
        room: trimmedRoom,
        description: trimmedDesc,
        ...(editingItem.category !== "panorama"
          ? { category: editCategory }
          : {}),
      });
      setEditingItem(null);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "保存素材信息失败");
    } finally {
      setSavingEdit(false);
    }
  }

  const actionLocked = busy || removingId !== null;
  const showPanoramaSection = filter === "all" || filter === "panorama";
  const showFloorplanSection = filter === "all" || filter === "floorplan";
  const showPhotoSection = filter === "all" || filter === "photo";

  const presetCategory: PropertyMaterialCategory = editingItem
    ? editingItem.category === "panorama"
      ? "panorama"
      : editCategory
    : "panorama";

  return (
    <section
      className="panel property-materials"
      aria-labelledby="materials-title"
    >
      <header className="property-materials-header">
        <div className="property-materials-heading">
          <h2 id="materials-title">房源素材</h2>
          <p className="property-materials-summary">
            按用途分区管理 VR
            全景主镜头、户型图与普通实拍图，后续视频制作与解说词撰写将按分类自动调用。
          </p>
        </div>
        {listingAction}
        {(!readFeedback || hasAnyAssets) && (
          <Segmented<MaterialFilterKey>
            aria-label="素材分类筛选"
            value={filter}
            onChange={setFilter}
            options={[
              { label: `全部 (${totalCount})`, value: "all" },
              { label: `VR 全景图 (${panoramas.length})`, value: "panorama" },
              { label: `户型图 (${floorplans.length})`, value: "floorplan" },
              { label: `普通实拍 (${photos.length})`, value: "photo" },
            ]}
          />
        )}
      </header>

      {imageReport && !imageProgress && (
        <p role="status" className="property-material-status-bar">
          {(["floorplan", "interior", "community"] as const)
            .map((key) => {
              const part = imageReport[key];
              return (
                {
                  floorplan: "户型图",
                  interior: "室内实拍",
                  community: "小区实景",
                }[key] +
                " · " +
                (part.unavailable
                  ? "未取得浏览器资料"
                  : part.error
                    ? `已保存 ${part.saved} 张，获取失败，可重试`
                    : part.saved
                      ? `已保存 ${part.saved} 张`
                      : "贝壳未提供")
              );
            })
            .join("　")}
        </p>
      )}
      {note && <div className="property-material-status-bar">{note}</div>}

      {readFeedback && (
        <div className="material-read-feedback">{readFeedback}</div>
      )}

      {(!readFeedback || hasAnyAssets) && (
        <div className="property-material-sections">
          {showPanoramaSection && (
            <section
              className="property-material-section"
              aria-labelledby="panoramas-title"
            >
              <div className="property-material-section-head">
                <div className="property-material-section-copy">
                  <h3 id="panoramas-title">{panoramas.length} 张 VR 全景图</h3>
                  <p>
                    用于视频主镜头渲染与空间运镜，支持从贝壳自动拉取、粘贴链接或本地导入
                    2:1 等距全景原图。
                  </p>
                </div>
                {panoramaActions && (
                  <div className="property-material-section-actions">
                    {panoramaActions}
                  </div>
                )}
              </div>

              {panoramas.length > 0 ? (
                <ul className="property-material-gallery is-panorama">
                  {panoramas.map((item, index) => (
                    <MaterialCard
                      key={item.id ?? `${item.url}-${index}`}
                      item={item}
                      aspectClass="is-panorama"
                      busy={actionLocked}
                      onPreview={() =>
                        setPreviewState({ category: "panorama", index })
                      }
                      onEdit={
                        item.editable ? () => openEditModal(item) : undefined
                      }
                      onDelete={
                        item.editable ? () => confirmRemove(item) : undefined
                      }
                    />
                  ))}
                </ul>
              ) : (
                <div className="property-material-empty">
                  <p>
                    暂未添加 VR
                    全景图。可使用右上角按钮从贝壳下载全景图、粘贴如视 VR
                    链接，或直接上传本地全景原图。
                  </p>
                </div>
              )}

              {vrFragments.length > 0 && (
                <section
                  className="property-material-fragments"
                  aria-label="单视角画面"
                >
                  <h4>单视角画面（{vrFragments.length} 张）</h4>
                  <ul className="property-material-gallery is-photo">
                    {vrFragments.map(({ index, face, url }) => {
                      const label = `拍摄点 ${index + 1} · ${({ front: "正", back: "背", left: "左", right: "右", up: "顶", down: "地" } as Record<string, string>)[face] ?? ""}面`;
                      return (
                        <li
                          key={`${index}-${face}`}
                          className="property-material-item"
                        >
                          <div className="property-material-frame is-photo">
                            <PreviewImage
                              key={url}
                              src={url}
                              alt={label}
                              loading="lazy"
                            />
                          </div>
                          <div className="property-material-caption">
                            <strong title={label}>{label}</strong>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </section>
          )}

          {showFloorplanSection && (
            <section
              className="property-material-section"
              aria-labelledby="floorplans-title"
            >
              <div className="property-material-section-head">
                <div className="property-material-section-copy">
                  <h3 id="floorplans-title">{floorplans.length} 张户型图</h3>
                  {imageProgress?.group === "floorplan" && (
                    <p role="status">{imageProgressText(imageProgress)}</p>
                  )}
                  <p>
                    完整保留平面布局、尺寸与指北针不裁切，供解说词识别空间动线及后续视频户型展示调用。
                  </p>
                </div>
                {canUploadSupplementary && onAddFloorplan && (
                  <div className="property-material-section-actions">
                    <Button
                      data-diag="ui.PropertiesPage.添加户型图"
                      icon={<Plus size={16} aria-hidden="true" />}
                      loading={addingFloorplan}
                      disabled={actionLocked}
                      onClick={onAddFloorplan}
                    >
                      添加户型图
                    </Button>
                  </div>
                )}
              </div>

              {floorplans.length > 0 ? (
                <ul className="property-material-gallery is-floorplan">
                  {floorplans.map((item, index) => (
                    <MaterialCard
                      key={item.id ?? `${item.url}-${index}`}
                      item={item}
                      aspectClass="is-floorplan"
                      busy={actionLocked}
                      onPreview={() =>
                        setPreviewState({ category: "floorplan", index })
                      }
                      onEdit={
                        item.editable ? () => openEditModal(item) : undefined
                      }
                      onDelete={
                        item.editable ? () => confirmRemove(item) : undefined
                      }
                    />
                  ))}
                </ul>
              ) : (
                <div className="property-material-empty">
                  <p>
                    {canUploadSupplementary
                      ? "暂未添加户型图。点击右上角「添加户型图」从本地选择 JPG / PNG，图片将完整留白展示不裁切。"
                      : "暂无户型图素材。"}
                  </p>
                </div>
              )}
            </section>
          )}

          {showPhotoSection && (
            <section
              className="property-material-section"
              aria-labelledby="photos-title"
            >
              <div className="property-material-section-head">
                <div className="property-material-section-copy">
                  <h3 id="photos-title">{photos.length} 张普通实拍图</h3>
                  {imageProgress && imageProgress.group !== "floorplan" && (
                    <p role="status">{imageProgressText(imageProgress)}</p>
                  )}
                  <p>
                    存放小区园林、建筑外立面、阳台视野或局部精装实拍，与 VR
                    全景图分开归档、互不混排。
                  </p>
                </div>
                {canUploadSupplementary && onAddPhoto && (
                  <div className="property-material-section-actions">
                    <Button
                      data-diag="ui.PropertiesPage.添加普通实拍图"
                      icon={<Plus size={16} aria-hidden="true" />}
                      loading={addingPhoto}
                      disabled={actionLocked}
                      onClick={onAddPhoto}
                    >
                      添加普通实拍图
                    </Button>
                  </div>
                )}
              </div>

              {photos.length > 0 ? (
                <>
                  {[false, true]
                    .filter((community) =>
                      photos.some(
                        (item) => Boolean(item.communityPhoto) === community,
                      ),
                    )
                    .map((community) => (
                      <div key={String(community)}>
                        <h4>{community ? "小区实景" : "房源实拍"}</h4>
                        <ul className="property-material-gallery is-photo">
                          {photos.map(
                            (item, index) =>
                              Boolean(item.communityPhoto) === community && (
                                <MaterialCard
                                  key={item.id ?? `${item.url}-${index}`}
                                  item={item}
                                  aspectClass="is-photo"
                                  busy={actionLocked}
                                  onPreview={() =>
                                    setPreviewState({
                                      category: "photo",
                                      index,
                                    })
                                  }
                                  onEdit={
                                    item.editable
                                      ? () => openEditModal(item)
                                      : undefined
                                  }
                                  onDelete={
                                    item.editable
                                      ? () => confirmRemove(item)
                                      : undefined
                                  }
                                />
                              ),
                          )}
                        </ul>
                      </div>
                    ))}
                </>
              ) : (
                <div className="property-material-empty">
                  <p>
                    {canUploadSupplementary
                      ? "暂未添加普通实拍图。点击右上角「添加普通实拍图」可批量导入小区环境、窗外视野或装修细节照片。"
                      : "暂无普通实拍图素材。"}
                  </p>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {fallbackFooterActions && (
        <footer className="property-material-footer">
          <div className="property-material-actions">
            {fallbackFooterActions}
          </div>
        </footer>
      )}

      <Modal
        title="编辑素材信息"
        open={editingItem !== null}
        onCancel={() => {
          if (!savingEdit) setEditingItem(null);
        }}
        onOk={() => void handleSaveEdit()}
        okText="保存修改"
        cancelText="取消"
        confirmLoading={savingEdit}
        destroyOnHidden
      >
        <Form layout="vertical" className="property-material-edit-form">
          {editingItem && editingItem.category !== "panorama" && (
            <Form.Item label="素材分类">
              <Segmented<"floorplan" | "photo">
                aria-label="调整素材分类"
                value={editCategory}
                onChange={setEditCategory}
                options={[
                  { label: "户型图", value: "floorplan" },
                  { label: "普通实拍图", value: "photo" },
                ]}
              />
            </Form.Item>
          )}
          <Form.Item
            label="素材名称"
            validateStatus={editError ? "error" : undefined}
            help={editError}
          >
            <Input
              aria-label="素材名称"
              maxLength={80}
              placeholder="例如：主卧、三室两厅户型图、小区中心花园"
              value={editRoom}
              onChange={(event) => {
                setEditRoom(event.target.value);
                if (editError) setEditError(undefined);
              }}
              onPressEnter={() => void handleSaveEdit()}
            />
            <div
              className="property-material-preset-row"
              aria-label="快捷名称建议"
            >
              {QUICK_NAME_PRESETS[presetCategory].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`property-material-preset-btn${editRoom.trim() === preset ? " is-active" : ""}`}
                  onClick={() => {
                    setEditRoom(preset);
                    if (editError) setEditError(undefined);
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>
          </Form.Item>
          <Form.Item label="画面备注（选填，供写稿与选镜参考）">
            <Input.TextArea
              aria-label="画面备注"
              rows={3}
              maxLength={300}
              showCount
              placeholder="例如：南向双阳台采光充足，窗外正对中心园林，解说词可重点介绍"
              value={editDescription}
              onChange={(event) => {
                setEditDescription(event.target.value);
                if (editError) setEditError(undefined);
              }}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={
          activePreviewItem && previewState
            ? `${activePreviewItem.room}（${previewState.index + 1}/${previewList.length}）`
            : "素材预览"
        }
        open={Boolean(activePreviewItem)}
        onCancel={() => setPreviewState(null)}
        width={920}
        footer={
          activePreviewItem && previewState ? (
            <div className="property-material-lightbox-footer">
              <div className="property-material-lightbox-meta">
                {activePreviewItem.description && (
                  <span>{activePreviewItem.description}</span>
                )}
              </div>
              <div className="property-material-lightbox-actions">
                {previewList.length > 1 && (
                  <>
                    <Button
                      icon={<ChevronLeft size={16} aria-hidden="true" />}
                      disabled={previewState.index <= 0}
                      onClick={() =>
                        setPreviewState((prev) =>
                          prev
                            ? { ...prev, index: Math.max(0, prev.index - 1) }
                            : null,
                        )
                      }
                    >
                      上一张
                    </Button>
                    <Button
                      disabled={previewState.index >= previewList.length - 1}
                      onClick={() =>
                        setPreviewState((prev) =>
                          prev
                            ? {
                                ...prev,
                                index: Math.min(
                                  previewList.length - 1,
                                  prev.index + 1,
                                ),
                              }
                            : null,
                        )
                      }
                    >
                      下一张 <ChevronRight size={16} aria-hidden="true" />
                    </Button>
                  </>
                )}
                {activePreviewItem.editable && (
                  <Button
                    icon={<Pencil size={15} aria-hidden="true" />}
                    onClick={() => {
                      const target = activePreviewItem;
                      setPreviewState(null);
                      openEditModal(target);
                    }}
                  >
                    编辑名称与备注
                  </Button>
                )}
                <Button type="primary" onClick={() => setPreviewState(null)}>
                  关闭
                </Button>
              </div>
            </div>
          ) : null
        }
        destroyOnHidden
      >
        {activePreviewItem?.url && (
          <div className="property-material-lightbox-stage">
            <img
              src={activePreviewItem.url}
              alt={`${activePreviewItem.room} 原图预览`}
            />
          </div>
        )}
      </Modal>
    </section>
  );
}
