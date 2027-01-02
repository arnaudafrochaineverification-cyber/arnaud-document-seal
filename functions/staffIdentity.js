
"use strict";

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const crypto = require("crypto");

const db = getFirestore();

const CEO_UID = "Zdi9MZk5uffixwVcJv9i576jmrS2";

function requireCEO(request) {
  if (
    !request.auth ||
    request.auth.uid !== CEO_UID
  ) {
    throw new HttpsError(
      "permission-denied",
      "Only the authorised CEO can manage staff identities."
    );
  }
}

function clean(value, max = 150) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

exports.createStaffIdentity = onCall(
  {
    region: "us-central1",
    maxInstances: 5
  },
  async (request) => {
    requireCEO(request);

    const name = clean(request.data?.name);
    const position = clean(request.data?.position);
    const department = clean(request.data?.department);
    const photoUrl = clean(request.data?.photoUrl, 1000);

    if (!name || !position || !department) {
      throw new HttpsError(
        "invalid-argument",
        "Enter the staff name, position and department."
      );
    }

    if (
      photoUrl &&
      !/^https:\/\//i.test(photoUrl)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "The photograph must use a secure HTTPS address."
      );
    }

    const staffId =
      "AFS-" +
      new Date().getFullYear() +
      "-" +
      crypto.randomBytes(4).toString("hex").toUpperCase();

    const staffRecord = {
      staffId,
      name,
      position,
      department,
      photoUrl,
      status: "Pending",
      createdBy: request.auth.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    const privateRef = db
      .collection("staffIdentity")
      .doc(staffId);

    const publicRef = db
      .collection("publicStaffIdentities")
      .doc(staffId);

    await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(privateRef);

      if (existing.exists) {
        throw new HttpsError(
          "already-exists",
          "Please create the staff record again."
        );
      }

      transaction.create(privateRef, staffRecord);

      transaction.create(publicRef, {
        staffId,
        name,
        position,
        department,
        photoUrl,
        status: "Pending",
        updatedAt: FieldValue.serverTimestamp()
      });
    });

    await db.collection("staffIdentityAuditLog").add({
      action: "staff_identity_created",
      staffId,
      performedBy: request.auth.uid,
      createdAt: FieldValue.serverTimestamp()
    });

    return {
      success: true,
      staffId,
      status: "Pending",
      message: "Staff identity created. CEO activation is still required."
    };
  }
);

exports.updateStaffIdentityStatus = onCall(
  {
    region: "us-central1",
    maxInstances: 5
  },
  async (request) => {
    requireCEO(request);

    const staffId = clean(request.data?.staffId, 40);
    const status = clean(request.data?.status, 20);

    if (
      !/^AFS-\d{4}-[A-F0-9]{8}$/.test(staffId) ||
      !["Active", "Suspended", "Revoked"].includes(status)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Enter a valid staff ID and status."
      );
    }

    const privateRef = db
      .collection("staffIdentity")
      .doc(staffId);

    const publicRef = db
      .collection("publicStaffIdentities")
      .doc(staffId);

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(privateRef);

      if (!snapshot.exists) {
        throw new HttpsError(
          "not-found",
          "Staff identity was not found."
        );
      }

      transaction.update(privateRef, {
        status,
        updatedAt: FieldValue.serverTimestamp()
      });

      transaction.set(publicRef, {
        staffId,
        name: snapshot.data().name,
        position: snapshot.data().position,
        department: snapshot.data().department,
        photoUrl: snapshot.data().photoUrl || "",
        status,
        updatedAt: FieldValue.serverTimestamp()
      });
    });

    await db.collection("staffIdentityAuditLog").add({
      action: "staff_identity_status_changed",
      staffId,
      newStatus: status,
      performedBy: request.auth.uid,
      createdAt: FieldValue.serverTimestamp()
    });

    return {
      success: true,
      staffId,
      status
    };
  }
);
