import { Router } from "express";
import multer from "multer";
import { tmpdir } from "node:os";
import { importProject } from "../controllers/projectLifecycle.js";
import { projectCreationLimiter } from "../middleware/rateLimiting.js";
import { ZIP_UPLOAD_LIMIT } from "../services/projectArchive.js";

export const zipImportRoute = Router();
const upload = multer({dest: tmpdir(), limits: {fileSize: ZIP_UPLOAD_LIMIT, files: 1, fields: 4, fieldSize: 2048}}).single("archive");
zipImportRoute.post("/", projectCreationLimiter, (req, res, next) => {
  upload(req, res, error => {
    if (!error) return next();
    return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
      error: error.code === "LIMIT_FILE_SIZE" ? "The ZIP must be 250 MB or smaller." : "Choose a single project ZIP file.",
    });
  });
}, importProject);
