// File: server/controllers/integrationController.ts
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Integration } from '../models/Integration.mongoose';

export const getIntegrations = async (req: Request, res: Response) => {
  try {
    const {
      search,
      limit = 20,
      offset = 0,
      orderBy = 'createdAt',
      orderDirection = 'DESC'
    } = req.query;

    const requestedLimit = Number(limit);
    const requestedOffset = Number(offset);
    const limitNum = Number.isSafeInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 20;
    const skipNum = Number.isSafeInteger(requestedOffset) ? Math.max(requestedOffset, 0) : 0;

    const queryFilter: any = {
      isActive: true,
      $or: [
        { isPublic: true },
        { user: null }
      ]
    };

    if (search && typeof search === 'string') {
      const safeSearch = search.slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      queryFilter.name = { $regex: safeSearch, $options: 'i' };
    }

    const sortOrder: any = {};    const validOrderBy = ['createdAt', 'updatedAt', 'name', 'isFeatured'];
    const sortField = validOrderBy.includes(orderBy as string) ? orderBy as string : 'createdAt';
    sortOrder[sortField] = orderDirection === 'ASC' ? 1 : -1;

    const [integrations, totalCount] = await Promise.all([
      Integration.find(queryFilter)
        .sort(sortOrder)
        .limit(limitNum)
        .skip(skipNum)
        .select('name description logo enableBackendFunctions isFeatured isPublic'),
      Integration.countDocuments(queryFilter)
    ]);
    
    res.json({
      success: true,
      data: integrations,
      pagination: {
        total: totalCount,
        limit: limitNum,
        offset: skipNum,
        hasMore: skipNum + integrations.length < totalCount
      },
      filters: {
        search: search || null
      }
    });

  } catch (error) {
    console.error('Error fetching integrations:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch integrations',
    });
  }
};

export const getIntegrationById = async (req: Request, res: Response) => {
  try {
    const { integrationid } = req.params;

    if (!mongoose.isValidObjectId(integrationid)) {
      return res.status(400).json({ success: false, error: 'Invalid integration ID' });
    }

    const integration = await Integration.findOne({
      _id: integrationid,
      isActive: true,
      $or: [{ isPublic: true }, { user: null }],
    }).select('name description logo enableBackendFunctions isFeatured isPublic prompt apiKeys');

    if (!integration) {
      return res.status(404).json({
        success: false,
        error: 'Integration not found'
      });
    }
    
    res.json({
      success: true,
      data: integration
    });

  } catch (error) {
    console.error('Error fetching integration:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch integration',
    });
  }
};

export const getFeaturedIntegrations = async (req: Request, res: Response) => {
  try {
    const integrations = await Integration.find({
      isFeatured: true,
      isActive: true,
      $or: [{ isPublic: true }, { user: null }],
    })
      .select('name description logo enableBackendFunctions');

    res.json({
      success: true,
      data: integrations,
      count: integrations.length
    });

  } catch (error) {
    console.error('Error fetching featured integrations:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch featured integrations',
    });
  }
};
