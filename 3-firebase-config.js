// הגדרות Firebase לפרויקט המשחק "העמקת היכרות – משחק מטבעות"
// הוראות התקנה מהירות:
// 1. צור פרויקט ב-https://console.firebase.google.com (תוכנית Spark חינמית מספיקה בהחלט).
// 2. הפעל Authentication -> Sign-in method -> Anonymous (כניסה אנונימית).
// 3. צור Realtime Database וודא ש-Database URL מופיע למטה.
// 4. העתק את פרטי האפליקציה (Web App) והחלף את ערכי ה-placeholder להלן.

export const firebaseConfig = {
  apiKey: "AIzaSyA0j-4-hR564YpOJrU_6nb-dnJFFC4raeE",
  authDomain: "bislam-coins-game.firebaseapp.com",
  databaseURL: "https://bislam-coins-game-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "bislam-coins-game",
  storageBucket: "bislam-coins-game.firebasestorage.app",
  messagingSenderId: "755236832473",
  appId: "1:755236832473:web:2514187012e85be79beac8"
};

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig &&
    firebaseConfig.apiKey &&
    !firebaseConfig.apiKey.startsWith("REPLACE_") &&
    firebaseConfig.databaseURL &&
    !firebaseConfig.databaseURL.includes("REPLACE_")
  );
}

/*
====================================================================
כללי אבטחה מומלצים עבור Firebase Realtime Database (Database Rules)
====================================================================
{
  "rules": {
    "rooms": {
      "$code": {
        ".read": "auth != null",
        ".write": "auth != null && (!data.exists() || data.child('hostUid').val() === auth.uid || data.child('phase').val() === 'lobby' || data.child('phase').val() === 'playing' || data.child('phase').val() === 'judging')",
        "hostUid": {
          ".validate": "newData.isString() && newData.val().length > 0"
        },
        "phase": {
          ".validate": "newData.isString() && (newData.val() === 'lobby' || newData.val() === 'playing' || newData.val() === 'judging' || newData.val() === 'finished')"
        },
        "closed": {
          ".validate": "newData.isBoolean()"
        },
        "settings": {
          ".validate": "newData.hasChildren(['initialCoins', 'timerMinutes', 'questions'])",
          "initialCoins": { ".validate": "newData.isNumber() && newData.val() >= 5 && newData.val() <= 100" },
          "timerMinutes": { ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 60" },
          "questions": { ".validate": "newData.hasChildren()" }
        },
        "answers": {
          "$pid": {
            "$qIdx": {
              ".write": "auth != null && root.child('rooms/' + $code + '/phase').val() === 'playing' && root.child('rooms/' + $code + '/players/' + $pid + '/uid').val() === auth.uid",
              ".validate": "newData.hasChildren(['text']) && newData.child('text').isString()"
            }
          }
        },
        "judged": {
          "$pid": {
            "$qIdx": {
              ".write": "auth != null && root.child('rooms/' + $code + '/hostUid').val() === auth.uid",
              ".validate": "newData.isString()"
            }
          }
        },
        "players": {
          "$pid": {
            ".validate": "newData.hasChildren(['name']) && newData.child('name').isString() && newData.child('name').val().length > 0 && newData.child('name').val().length <= 60"
          }
        }
      }
    }
  }
}
*/
