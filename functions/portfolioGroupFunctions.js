function createPortfolioGroupFunctions({
  functions,
  admin,
  requireSignedIn,
  requireConfiguredAppCheck,
  enforceQuota,
}) {
  return {
    joinPortfolioGroup: functions.https.onCall(async (data, context) => {
      const uid = requireSignedIn(context);
      requireConfiguredAppCheck(context);
      await enforceQuota(context, "join_portfolio_group", 20, 60);

      const request = data?.data ?? data ?? {};
      const inviteCode = String(request.inviteCode || "")
        .trim()
        .toUpperCase();
      if (!/^[A-HJ-NP-Z2-9]{6}$/.test(inviteCode)) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "올바른 6자리 초대 코드를 입력해 주세요."
        );
      }

      const db = admin.firestore();
      const query = db
        .collection("portfolioGroups")
        .where("inviteCode", "==", inviteCode)
        .limit(2);
      const groupId = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(query);
        if (snapshot.empty) {
          throw new functions.https.HttpsError(
            "not-found",
            "초대 코드와 일치하는 그룹이 없습니다."
          );
        }
        if (snapshot.size > 1) {
          throw new functions.https.HttpsError(
            "failed-precondition",
            "초대 코드가 중복되었습니다. 관리자에게 문의해 주세요."
          );
        }
        const groupDocument = snapshot.docs[0];
        const memberUids = Array.isArray(groupDocument.data().memberUids)
          ? groupDocument.data().memberUids
          : [];
        if (!memberUids.includes(uid)) {
          transaction.update(groupDocument.ref, {
            memberUids: admin.firestore.FieldValue.arrayUnion(uid),
          });
        }
        return groupDocument.id;
      });
      return { groupId };
    }),
  };
}

module.exports = { createPortfolioGroupFunctions };
