# בדיקת אזורים של Vertex AI — מדריך בעברית

## מטרת הבדיקה

בדיקת האזורים עונה באמצעות ראיות על שאלה ממוקדת: **האם מודל publisher מסוים של Vertex AI מגיב ממיקום מסוים?**

הבדיקה שולחת בקשת `generateContent` מינימלית לכל צמד נבחר של מודל × אזור ומסווגת את תוצאת ה־HTTP. היא אינה מודדת איכות מודל, תפוקה או תושבות נתונים.

## דרישות מוקדמות

1. בחירת פרויקט Google Cloud שבו Vertex AI API מופעל.
2. התחברות מקומית עם Application Default Credentials:

   ```powershell
   gcloud auth application-default login
   ```

3. הגדרת `GCP_PROJECT` בקובץ `.env`. ממשק הבדיקה מאפשר פרויקט זמני רק אם לא הוגדר פרויקט בשרת.
4. מתן הרשאה לזהות המחוברת להפעיל publisher models בפרויקט.

הבדיקה משתמשת ב־OAuth/ADC. המשתנה `GEMINI_API_KEY` אינו קשור אליה.

## מבנה נקודות הקצה

```text
/v1/projects/{project}/locations/{region}/publishers/google/models/{model}:generateContent
```

| סוג מיקום | דוגמה ל־hostname |
| --- | --- |
| גלובלי | `aiplatform.googleapis.com` |
| multi-region אירופה | `aiplatform.eu.rep.googleapis.com` |
| multi-region ארה״ב | `aiplatform.us.rep.googleapis.com` |
| אזור יחיד | `{region}-aiplatform.googleapis.com` |

כל קריאה שולחת `ping`. בדיקות טקסט מוגבלות ל־16 טוקני פלט. בדיקות Gemini 4 משתמשות ברמת חשיבה `LOW` ומשמיטות את הטמפרטורה. בדיקות Gemini Image משתמשות ב־`responseModalities: ["TEXT", "IMAGE"]` ובמגבלה של 4,096 טוקני פלט. תגובה מוצלחת מעידה על זמינות נקודת הקצה גם אם לא התקבלה תמונה.

קבוצת **Gemini 4** כוללת את Hydrogen, Neon, Carbon ו־Argon, וכן גרסאות Cyber של Neon, Carbon ו־Argon הזמינות לפרויקטים שאושרו. הגישה תלויה בפרויקט ובמיקום שנבחר. Gemini 4 Live ו־Live Translate משתמשים ב־API נפרד לאודיו. [קטלוג נקודות הקצה של Google Cloud](https://docs.cloud.google.com/gemini/platform/resources/locations)

## מודלי תמונה של Gemini

קבוצת **Gemini Image** כוללת את מזהי המודלים הבאים ב־Google Cloud, שנבדקו מול התיעוד ב־8 בספטמבר 2026:

| מודל | מזהה מודל |
| --- | --- |
| Gemini 3.1 Flash Image (Nano Banana 2) | `gemini-3.1-flash-image` |
| Gemini 3.1 Flash-Lite Image (Nano Banana 2 Lite) | `gemini-3.1-flash-lite-image` |
| Gemini 3 Pro Image (Nano Banana Pro) | `gemini-3-pro-image` |
| Gemini 2.5 Flash Image (Nano Banana) | `gemini-2.5-flash-image` |

המודלים והגדרות הפלט מתועדים ב[מדריך יצירת התמונות של Google](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation). מועדי פרישה מופיעים ב[תיעוד מחזור חיי המודלים](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/model-versions). המטריצה בודקת את המיקומים שנבחרו; הופעה בקטלוג אינה מבטיחה זמינות בכל אזור.

המשתנה `VERTEX_PROBE_MODELS` מחליף את רשימת ברירת המחדל. אם הוא מוגדר אצלך ב־`.env`, הוסף את המזהים של המודלים שברצונך לבדוק או הסר את ההגדרה כדי להשתמש בקטלוג המלא. לאחר שינוי `.env`, הפעל מחדש את השרת ורענן את דף האזורים.

## פסקי דין

| תוצאה | משמעות |
| --- | --- |
| זמין | נקודת הקצה החזירה HTTP 2xx. |
| מגבלת מכסה | HTTP 429; המודל מפורסם במיקום, אך המכסה מנעה יצירה. נספר כזמין. |
| לא מוגש | HTTP 404, או הודעת HTTP 400 מתאימה שמציינת שהמודל אינו זמין במיקום. |
| הרשאה נדחתה | HTTP 401 או 403. התוצאה אינה מוכיחה שהמודל לא זמין. |
| פג זמן | הבקשה חרגה מזמן ההמתנה. timeout אינו נחשב לחוסר זמינות. |
| שגיאה | כשל תעבורה או שגיאת ספק שלא סווגה. כשלי תעבורה מקבלים ניסיון נוסף אחד. |

לחיצה על תא במטריצה מציגה את נקודת הקצה, הסטטוס, זמן התגובה, מידע על ניסיון חוזר והודעת הספק. הכפתור **העתקת Markdown** מעתיק מטריצה קומפקטית להערות הלימוד.

## הגדרה דרך הסביבה

אפשר להרחיב את הקטלוג באמצעות משתני סביבה מופרדים בפסיקים:

- `VERTEX_PROBE_MODELS`
- `VERTEX_PROBE_REGIONS`
- `VERTEX_PROBE_DEFAULT_REGIONS`
- `VERTEX_PROBE_TIMEOUT_MS` — ברירת מחדל `30000`
- `VERTEX_PROBE_CONCURRENCY` — ברירת מחדל `8`

מזהים לא מוכרים נשמרים, ולכן אפשר לבדוק מודל או מיקום חדשים בלי לשנות קוד.

## מגבלות ופרשנות

- התוצאה היא תצפית נקודתית עבור פרויקט וזהות מסוימים.
- קטלוגי מודלים ומיקומי הגשה משתנים עם הזמן.
- IAM, מדיניות ארגון, VPC Service Controls, קיבולת ומכסה עשויים להשפיע.
- המטריצה מפעילה קריאות יצירה אמיתיות ועשויה לצרוך מכסה.
- זמן התגובה מיועד לאבחון ואינו benchmark מבוקר.
- Gemini Developer API משתמש בנקודת קצה גלובלית ונמצא מחוץ לבדיקה הזו.

## מסקנת הלימוד

חשוב להפריד בין שלושה מצבים: מודל מפורסם וניתן להפעלה; מודל מפורסם אך חסום כרגע בגלל מכסה או הרשאה; ומודל שאינו מפורסם במיקום. תוצאת pass/fail יחידה מסתירה אם מקור הבעיה הוא טופולוגיה, הרשאות או קיבולת.

