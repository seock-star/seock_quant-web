const crypto = require("crypto");

function createFunctionSecurity({ functions, admin }) {
  function callerIdentity(context) {
    const uid = context?.auth?.uid;
    if (uid) return `uid:${uid}`;
    const forwarded = context?.rawRequest?.headers?.["x-forwarded-for"];
    const ip = String(forwarded || context?.rawRequest?.ip || "unknown")
      .split(",")[0]
      .trim();
    return `ip:${ip}`;
  }

  async function enforceQuota(context, action, limit, windowMinutes) {
    const db = admin.firestore();
    const now = Date.now();
    const windowMs = windowMinutes * 60 * 1000;
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const identityHash = crypto
      .createHash("sha256")
      .update(callerIdentity(context))
      .digest("hex")
      .slice(0, 24);
    const reference = db
      .collection("requestQuotas")
      .doc(`${action}_${identityHash}_${windowStart}`);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      const count = snapshot.exists ? Number(snapshot.data().count) || 0 : 0;
      if (count >= limit) {
        throw new functions.https.HttpsError(
          "resource-exhausted",
          `요청이 많습니다. ${windowMinutes}분 후 다시 시도해 주세요.`
        );
      }
      transaction.set(
        reference,
        {
          action,
          identityHash,
          count: count + 1,
          windowStart: new Date(windowStart).toISOString(),
          expiresAt: admin.firestore.Timestamp.fromMillis(
            windowStart + windowMs * 2
          ),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  }

  function requireConfiguredAppCheck(context) {
    if (process.env.ENFORCE_APP_CHECK !== "true") return;
    if (!context?.app) {
      throw new functions.https.HttpsError(
        "failed-precondition",
        "유효한 Firebase App Check 토큰이 필요합니다."
      );
    }
  }

  function requireSignedIn(context) {
    if (!context?.auth?.uid) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "로그인이 필요합니다."
      );
    }
    return context.auth.uid;
  }

  function requireAdmin(context) {
    const uid = requireSignedIn(context);
    if (context.auth.token?.admin !== true) {
      throw new functions.https.HttpsError(
        "permission-denied",
        "관리자 권한이 필요합니다."
      );
    }
    return uid;
  }

  return {
    enforceQuota,
    requireConfiguredAppCheck,
    requireSignedIn,
    requireAdmin,
  };
}

module.exports = { createFunctionSecurity };
