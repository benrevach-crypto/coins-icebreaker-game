# העמקת היכרות – משחק מטבעות (ביסל״ם)

אפליקציית ווב סטטית בעברית (RTL) למשחק היכרות קבוצתי, מוכנה לפריסה ב-GitHub Pages עם סנכרון בזמן אמת דרך Firebase Realtime Database וכוללת מצב מהיר מקומי ללא רשת.

## הגדרת Firebase ב-5 צעדים
1. היכנס ל-[Firebase Console](https://console.firebase.google.com) וצור פרויקט חדש (תוכנית Spark חינמית).
2. פתח **Authentication -> Sign-in method** והפעל **Anonymous**.
3. פתח **Realtime Database**, לחץ על **Create Database** ובחר אזור (למשל `europe-west1`).
4. ב-**Realtime Database -> Rules** הדבק את כללי האבטחה המופיעים בהערה בתחתית `firebase-config.js` ופרסם.
5. בהגדרות הפרויקט (**Project settings -> Your apps -> Web app**) העתק את האובייקט `firebaseConfig` והדבק ב-`firebase-config.js`.

## פריסה ל-GitHub Pages
1. חלץ את קובץ ה-ZIP והעתק את כל הקבצים (`index.html`, `firebase-config.js`, `README.md`, ותיקיות `assets/`, `css/`, `js/`) אל הענף הראשי של הריפו `benrevach-crypto/coins-icebreaker-game`.
2. ב-GitHub, עבור ל-**Settings -> Pages**, בחר **Deploy from a branch**, בחר את הענף הראשי ואת תיקיית `/ (root)` ושמור.

## בדיקות קבלה מומלצות
- פתיחת חדר בדפדפן מחשב וסריקת QR מ-3 מכשירים שונים — וידוא הופעה מיידית בלובי.
- השוואת הטיימר בין המכשירים בזמן משחק פעיל.
- רענון עמוד או ניתוק קצר וחזרה — וידוא חזרה לאותו שחקן, שאלה וטקסט שהוקלד.
- בדיקת קניית תשובה, ביטול/החלפת מוכר, סימון נכון/שגוי בשיפוט ווידוא עקביות סך המטבעות כולל קופת הקנסות.
- בדיקת מצב "מהיר ללא רשת" במכשיר אחד ללא תלות בשרת.
