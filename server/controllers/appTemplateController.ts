// File: server/controllers/appTemplateController.ts
import { Request, Response } from 'express';
import { AppTemplate } from '../models/AppTemplate.mongoose';

export const getAllAppTemplates = async (req: Request, res: Response): Promise<void> => {
  try {
    const templates = await AppTemplate.find({ isActive: true }).sort({ _id: 'asc' });
    
    res.status(200).json({
      success: true,
      data: templates,
      count: templates.length
    });
  } catch (error) {
    console.error('Error fetching app templates:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch app templates',
      message: (error instanceof Error) ? error.message : 'Unknown error'
    });
  }
};