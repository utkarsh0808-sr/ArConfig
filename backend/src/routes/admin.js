const express = require("express");
const controller = require("../controllers/adminController");
const { requireAdmin } = require("../middleware/requireSession");

const router = express.Router();
router.use(requireAdmin);
router.get("/users", controller.users);
router.post("/users/:id/status", controller.updateStatus);           // { status: ACTIVE | DEACTIVATED | DECLINED }
router.post("/users/:id/role", controller.updateRole);               // { role: ADMIN | USER }
router.post("/users/:id/devices/:deviceId", controller.updateDevice); // { status: APPROVED | REVOKED }
router.get("/audit", controller.audit);

module.exports = router;
