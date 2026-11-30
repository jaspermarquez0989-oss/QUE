
  /*
    MIT License
    
    Copyright (c) 2025 Christian I. Cabrera || XianFire Framework
    Mindoro State University - Philippines

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
    */
    
import express from "express";
import {
  callNext,
  dispensePrescriptionItem,
  homePage,
  prescriptionAction,
  queueAction
} from "../controllers/homeController.js";
import {
  checkMedicineMatch,
  createCustomerTicket,
  customerPage
} from "../controllers/customerController.js";
import {
  staffLogin,
  staffLoginPage,
  staffLogout
} from "../controllers/authController.js";
import { cancelKioskTicket, createKioskTicket } from "../controllers/kioskController.js";
import { requireKioskToken } from "../middleware/kioskToken.js";
import {
  issueCsrfToken,
  requireStaff,
  verifyCsrfToken
} from "../middleware/requireStaff.js";

const router = express.Router();

router.get("/staff/login", staffLoginPage);
router.post("/staff/login", staffLogin);
router.get("/", requireStaff, homePage);
router.post("/staff/logout", requireStaff, verifyCsrfToken, staffLogout);
router.post("/staff/queue/call-next", requireStaff, verifyCsrfToken, callNext);
router.post("/staff/queue/:id/:action", requireStaff, verifyCsrfToken, queueAction);
router.post("/staff/prescriptions/:id/:action", requireStaff, verifyCsrfToken, prescriptionAction);
router.post("/staff/prescriptions/:id/items/:itemId/dispense", requireStaff, verifyCsrfToken, dispensePrescriptionItem);
router.get("/customer/medicines/check", checkMedicineMatch);
router.get("/customer", issueCsrfToken, customerPage);
router.post("/customer/queue", verifyCsrfToken, createCustomerTicket);
// The PharmaSafe kiosk asks for a ticket for each order (shared token, no session or CSRF form).
router.post("/api/v1/kiosk-tickets", requireKioskToken, createKioskTicket);
router.post("/api/v1/kiosk-tickets/:reference/cancel", requireKioskToken, cancelKioskTicket);

export default router;
