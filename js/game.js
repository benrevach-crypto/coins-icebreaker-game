export const DEFAULT_QUESTIONS = [
  "מה שם החיבה שלו/ה?",
  "איפה הוא/היא גר/ה?",
  "האם יודע/ת לנגן בכלי נגינה, ואם כן איזה?",
  "מה שם בן/בת הזוג?",
  "מה העיסוק של בן/בת הזוג?",
  "האם יש לו/ה בעלי חיים בבית? איזה?",
  "מה המאכל האהוב עליו/ה?",
  "מה המאכל השנוא עליו/ה?",
  "זמר/ת או להקה אהוב/ה?",
  "תחביב עיקרי?",
  "אם לא היה/הייתה מפקד/ת בצה\"ל – במה היה/הייתה עוסק/ת היום?"
];

export function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function assignDerangementTargets(playersList) {
  const n = playersList.length;
  if (n < 2) return playersList;

  let indices = playersList.map((_, i) => i);
  let valid = false;
  let attempts = 0;

  while (!valid && attempts < 400) {
    attempts++;
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    valid = indices.every((targetIdx, idx) => targetIdx !== idx);
  }

  if (!valid) {
    indices = playersList.map((_, i) => (i + 1) % n);
  }

  return playersList.map((player, idx) => ({
    ...player,
    targetId: playersList[indices[idx]].id
  }));
}

export function computeEconomyState(room) {
  const initialCoins = Number(room?.settings?.initialCoins ?? 15);
  const questions = Array.isArray(room?.settings?.questions) ? room.settings.questions : DEFAULT_QUESTIONS;
  const playersObj = room?.players || {};
  const answersObj = room?.answers || {};
  const judgedObj = room?.judged || {};
  const phase = room?.phase || "lobby";

  const coinsByPlayer = {};
  Object.keys(playersObj).forEach((pid) => {
    coinsByPlayer[pid] = initialCoins;
  });

  let finePool = 0;

  Object.keys(playersObj).forEach((pid) => {
    const pAnswers = answersObj[pid] || {};
    const pJudged = judgedObj[pid] || {};

    questions.forEach((_, qIdx) => {
      const ans = pAnswers[qIdx] || { text: "", boughtFromId: null };
      const text = typeof ans.text === "string" ? ans.text.trim() : "";
      const sellerId = ans.boughtFromId || null;

      if (sellerId && sellerId !== pid && Object.prototype.hasOwnProperty.call(coinsByPlayer, sellerId)) {
        coinsByPlayer[pid] -= 1;
        coinsByPlayer[sellerId] += 1;
      }

      if (phase === "judging" || phase === "finished") {
        const manualJudgment = pJudged[qIdx];
        if (text === "") {
          if (manualJudgment !== "waived") {
            coinsByPlayer[pid] -= 3;
            finePool += 3;
          }
        } else if (manualJudgment === "wrong") {
          if (sellerId && sellerId !== pid && Object.prototype.hasOwnProperty.call(coinsByPlayer, sellerId)) {
            coinsByPlayer[pid] -= 1;
            coinsByPlayer[sellerId] -= 1;
            finePool += 2;
          } else {
            coinsByPlayer[pid] -= 2;
            finePool += 2;
          }
        }
      }
    });
  });

  return { coinsByPlayer, finePool };
}
