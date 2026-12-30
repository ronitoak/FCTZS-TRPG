"use strict";

// シナリオ登録フォームの画像確認と入力値整形を行い、一覧・詳細で扱える共通形式へ保存する。
(() => {

const ScenarioTagsApi = typeof window !== "undefined" ? window.ScenarioTags : null;
const ScenarioClassificationUiApi =
  typeof window !== "undefined" ? window.ScenarioClassificationUi : null;

Utils.domReady(async () => {
    const form = document.getElementById("scenario-form");
    if (!form) return;

    const systemSelect = document.getElementById("system-select");
    Utils.fillSystemSelect(systemSelect, {
      includeEmpty: true,
      emptyLabel: "選択してください"
    });

    const classificationMount = document.getElementById("scenario-create-classification-mount");
    if (classificationMount && ScenarioTagsApi && ScenarioClassificationUiApi) {
      ScenarioClassificationUiApi.mountClassificationForm(classificationMount, ScenarioTagsApi);
      ScenarioClassificationUiApi.bindClassificationMmgOnSystemChange(systemSelect, form);
    }

    await Utils.initAuthAndHeader('common-nav', '../');

    const imageFileInput = document.getElementById("image-file");
    const imagePreviewContainer = document.getElementById("image-preview-container");
    const imagePreview = document.getElementById("image-preview");

    Utils.setupImagePreview(imageFileInput, imagePreview, imagePreviewContainer);

    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const submitBtn = form.querySelector("button[type=submit]");
        submitBtn.disabled = true;

        const fd = new FormData(form);

        let imageUrl = null;
        if (imageFileInput?.files[0]) {
            imageUrl = await Utils.uploadImageAsWebp(imageFileInput.files[0], "scenario");
        }

        const systemVal = String(fd.get("system") || "");
        let classificationFields = {};
        if (ScenarioTagsApi && ScenarioClassificationUiApi) {
          const raw = ScenarioClassificationUiApi.readClassificationFromFormLike(fd);
          const built = ScenarioClassificationUiApi.buildClassificationRequestPayload(raw, systemVal);
          const validated = ScenarioTagsApi.validateScenarioClassification({
            system: systemVal,
            ...built
          });
          if (!validated.ok) {
            const first = validated.errors[0];
            Utils.showToast(first?.message || "分類タグの入力が不正です", "error");
            submitBtn.disabled = false;
            return;
          }
          classificationFields = validated.value;
        }

        const payload = {
            title: fd.get("title"),
            system: fd.get("system"),
            author: fd.get("author") || null,
            official_url: fd.get("official_url") || null,
            description: fd.get("description") || null,
            notes: fd.get("notes") || null,
            image_url: imageUrl,
            trend_story_chaos: fd.get("trend_story_chaos") || null,
            trend_avatar_clear: fd.get("trend_avatar_clear") || null,
            trend_harmony_active: fd.get("trend_harmony_active") || null,
            min_players: fd.get("min_players") ? parseInt(fd.get("min_players"), 10) : 1,
            max_players: fd.get("max_players") ? parseInt(fd.get("max_players"), 10) : 4,
            play_time_minutes: fd.get("play_time_minutes") ? parseInt(fd.get("play_time_minutes"), 10) : 180,
            ...classificationFields
        };

        try {
            const result = await Utils.apiPost("scenarios", payload);
            const row = Array.isArray(result) ? result[0] : result;
            Utils.showToast("シナリオを登録しました", "success");
            if (row?.id) {
                location.href = `detail.html?id=${encodeURIComponent(row.id)}`;
            } else {
                location.href = "index.html";
            }
        } catch (err) {
            console.error(err);
            Utils.showToast("登録失敗: " + err.message, "error");
            submitBtn.disabled = false;
        }
    });
});
})();