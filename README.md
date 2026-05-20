# Facebook Ad Preview Link & Screenshot Tool

Automatically fetch Facebook ad `fb.me` preview links and write screenshots directly into Google Sheet.

---

## 功能說明

| 工具 | 說明 |
|---|---|
| 🔗 工具一：抓取 fb.me | 在 Ads Manager 勾選廣告後，自動抓取 fb.me 短網址並寫入 Google Sheet |
| 📸 工具二：截圖工具 | 從 Google Sheet 讀取 fb.me 網址，自動開啟、截圖，並將截圖直接寫入 Sheet 的 Screenshot 欄位 |

---

## 安裝步驟

### 第一步：建立 Google Sheet

1. 開啟 [Google Sheets](https://sheets.google.com)，新增一份空白試算表
2. 在第一行手動建立以下表頭：

   | A | B | C | D |
   |---|---|---|---|
   | ad_id | name | fbme | status |

3. 記下試算表的 **ID**（網址中 `/d/` 與 `/edit` 之間的那段字串）

---

### 第二步：建立 Google Apps Script

1. 在 Google Sheet 上方點選「**擴充功能 > Apps Script**」
2. 刪除編輯器中所有內容，貼上以下程式碼，並將第一行的 ID 換成你自己的：

```javascript
const SPREADSHEET_ID = '貼上你的 Google Sheet ID';

function getSheet() {
  return SpreadsheetApp.openById(SPREADSHEET_ID).getSheets()[0];
}

function doGet(e) {
  const sheet = getSheet();
  const data = sheet.getDataRange().getValues();

  const urls = [];
  for (let i = 1; i < data.length; i++) {
    const fbme = String(data[i][2] || '').trim();
    const name = String(data[i][1] || '').trim();
    if (fbme && fbme.includes('fb.me')) {
      urls.push({ row: i + 1, name, url: fbme });
    }
  }

  return ContentService
    .createTextOutput(JSON.stringify({ urls }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents);
    const sheet = getSheet();

    if (payload.action === 'screenshot') {
      if (!sheet.getRange(1, 5).getValue()) {
        sheet.getRange(1, 5).setValue('Screenshot');
        sheet.getRange(1, 5).setFontWeight('bold');
      }

      const dataUri = 'data:image/png;base64,' + payload.imageBase64;
      const cellImage = SpreadsheetApp.newCellImage()
        .setSourceUrl(dataUri)
        .build();

      sheet.getRange(payload.row, 5).setValue(cellImage);

      const imgH = Math.min(Math.max(Number(payload.imageHeight) || 300, 150), 500);
      sheet.setRowHeight(payload.row, Math.round(imgH * 0.5));
      sheet.setColumnWidth(5, Number(payload.imageWidth) || 320);

      return ContentService
        .createTextOutput(JSON.stringify({ ok: true }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 工具一：寫入廣告資料
    sheet.appendRow([
      payload.ad_id  || '',
      payload.name   || '',
      payload.fbme   || '',
      payload.status || ''
    ]);

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
```

3. 點右上角「**部署 > 新增部署作業**」
4. 類型選「**網頁應用程式**」，設定如下：
   - 執行身分：**我（你的帳號）**
   - 誰可以存取：**所有人**
5. 點「部署」，授權後複製產生的 **Web App URL**

> 之後若修改了 Apps Script，需至「**部署 > 管理部署作業 > 編輯 > 建立新版本**」重新部署才會生效。

---

### 第三步：安裝 Chrome 擴充功能

1. 開啟 Chrome，網址列輸入：
   ```
   chrome://extensions/
   ```
2. 右上角開啟「**開發人員模式**」
3. 點「**載入未封裝項目**」，選擇本資料夾（包含 `manifest.json` 的那個）
4. 擴充功能圖示出現在工具列即完成

---

### 第四步：填入 Web App URL

點開擴充功能，將剛才複製的 **Web App URL** 貼入最上方的輸入框。

---

## 使用方式

### 🔗 工具一：抓取 fb.me

1. 前往 [Facebook Ads Manager](https://business.facebook.com/adsmanager)
2. 勾選要抓取的廣告（可多選）
3. 點開擴充功能，切換到「抓取 fb.me」頁籤
4. 點「**掃描已勾選廣告**」
5. 擴充功能會自動開啟預覽、取得 fb.me 連結並寫入 Google Sheet

### 📸 工具二：截圖工具

1. 確認 Google Sheet 中已有 fb.me 連結（完成工具一後）
2. 點開擴充功能，切換到「截圖工具」頁籤
3. 點「**開始截圖並寫入 Google Sheet**」
4. 截圖完成後會直接出現在 Sheet 的 **E 欄（Screenshot）**

---

## 注意事項

- 這是「未封裝」擴充功能，Chrome 偶爾會提示停用，關閉提示即可
- 截圖期間請勿手動切換分頁，避免截到錯誤畫面
- 若頁面載入較慢，可調高「截圖前額外等待時間」
- Apps Script 單次執行上限為 6 分鐘，廣告數量多時建議分批執行

---

## 檔案結構

```
merged/
├── manifest.json       # 擴充功能設定
├── background.js       # Service Worker（截圖、視窗管理、上傳）
├── content.js          # 注入 Facebook 頁面（抓取廣告資訊）
├── popup.html          # 擴充功能彈出視窗介面
├── popup.js            # 彈出視窗邏輯
└── README.md           # 本說明文件
```
