
"use strict";

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const {
  getFirestore,
  FieldValue
} = require("firebase-admin/firestore");
const crypto = require("crypto");

const db = getFirestore();

const CEO_UID = "Zdi9MZk5uffixwVcJv9i576jmrS2";

function requireCEO(request) {
  if (!request.auth || request.auth.uid !== CEO_UID) {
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

// ==========================================
// 1. CREATE STAFF IDENTITY
// ==========================================

exports.createStaffIdentity = onCall(
  { region: "us-central1", maxInstances: 5 },
  async (request) => {
    requireCEO(request);

    const name = clean(request.data?.name);
    const position = clean(request.data?.position);
    const department = clean(request.data?.department);
    const photoUrl = clean(request.data?.photoUrl, 1000);

    if (!name || !position || !department) {
      throw new HttpsError(
        "invalid-argument",
        "Name, position and department are required."
      );
    }

    if (photoUrl && !/^https:\/\//i.test(photoUrl)) {
      throw new HttpsError(
        "invalid-argument",
        "Photo URL must use HTTPS."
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

    const privateRef = db.collection("staffIdentity").doc(staffId);
    const publicRef = db.collection("publicStaffIdentities").doc(staffId);

    await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(privateRef);

      if (existing.exists) {
        throw new HttpsError(
          "already-exists",
          "Please create the staff identity again."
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
      message: "Staff identity created. CEO activation is required."
    };
  }
);

// ==========================================
// 2. UPDATE STAFF IDENTITY STATUS
// ==========================================

exports.updateStaffIdentityStatus = onCall(
  { region: "us-central1", maxInstances: 5 },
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
        "Staff ID or status is invalid."
      );
    }

    const privateRef = db.collection("staffIdentity").doc(staffId);
    const publicRef = db.collection("publicStaffIdentities").doc(staffId);

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(privateRef);

      if (!snapshot.exists) {
        throw new HttpsError(
          "not-found",
          "Staff identity was not found."
        );
      }

      const record = snapshot.data();

      transaction.update(privateRef, {
        status,
        updatedAt: FieldValue.serverTimestamp()
      });

      transaction.set(publicRef, {
        staffId,
        name: record.name,
        position: record.position,
        department: record.department,
        photoUrl: record.photoUrl || "",
        status,
        updatedAt: FieldValue.serverTimestamp()
      });
    });

    await db.collection("staffIdentityAuditLog").add({
      action: "staff_identity_status_updated",
      staffId,
      newStatus: status,
      performedBy: request.auth.uid,
      createdAt: FieldValue.serverTimestamp()
    });

    return { success: true, staffId, status };
  }
);

// ==========================================
// 3. PUBLIC STAFF ID VERIFICATION
// ==========================================

exports.getPublicStaffIdentity = onCall(
  { region: "us-central1", maxInstances: 5 },
  async (request) => {
    const staffId = clean(request.data?.staffId, 40).toUpperCase();

    if (!/^AFS-\d{4}-[A-F0-9]{8}$/.test(staffId)) {
      throw new HttpsError(
        "invalid-argument",
        "Please enter a valid AFROCHAINE staff ID."
      );
    }

    const snapshot = await db
      .collection("publicStaffIdentities")
      .doc(staffId)
      .get();

    if (!snapshot.exists) {
      return {
        success: true,
        found: false,
        message: "No matching staff identity was found."
      };
    }

    const record = snapshot.data();

    return {
      success: true,
      found: true,
      staff: {
        staffId: record.staffId,
        name: record.name,
        position: record.position,
        department: record.department,
        photoUrl: record.photoUrl || "",
        status: record.status
      }
    };
  }
);

// ==========================================
// 4. CEO: LIST STAFF IDENTITIES
// ==========================================

exports.listStaffIdentities = onCall(
  { region: "us-central1", maxInstances: 5 },
  async (request) => {
    requireCEO(request);

    const snapshot = await db
      .collection("staffIdentity")
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();

    const staff = snapshot.docs.map((doc) => {
      const record = doc.data();

      return {
        staffId: record.staffId,
        name: record.name,
        position: record.position,
        department: record.department,
        photoUrl: record.photoUrl || "",
        status: record.status,
        createdAt: record.createdAt
          ? record.createdAt.toDate().toISOString()
          : null
      };
    });

    return {
      success: true,
      total: staff.length,
      staff
    };
  }
);
