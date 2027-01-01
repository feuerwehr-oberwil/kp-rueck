/**
 * User management (admin only).
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { request as httpRequest, requestVoid } from '../http'
import type { ApiStationDevice, ApiUser, ApiUserCreate, ApiUserUpdate } from '../types'
import type { In } from '../wire'

export class UsersApi {
  // User Management (Admin only)
  async getUsers(): Promise<ApiUser[]> {
    return httpRequest<ApiUser[]>('/api/users/')
  }

  async createUser(user: ApiUserCreate): Promise<ApiUser> {
    return httpRequest<ApiUser>('/api/users/', {
      method: 'POST',
      body: JSON.stringify(user),
    })
  }

  async updateUser(userId: string, user: ApiUserUpdate): Promise<ApiUser> {
    return httpRequest<ApiUser>(`/api/users/${userId}`, {
      method: 'PUT',
      body: JSON.stringify(user),
    })
  }

  async resetUserPassword(userId: string, newPassword: string): Promise<void> {
    return requestVoid(`/api/users/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ new_password: newPassword }),
    })
  }

  async deleteUser(userId: string, permanent: boolean = false): Promise<void> {
    const url = permanent ? `/api/users/${userId}?permanent=true` : `/api/users/${userId}`
    return requestVoid(url, {
      method: 'DELETE',
    })
  }

  // «Stations-PC» (Admin only)
  async getStationDevices(): Promise<ApiStationDevice[]> {
    return httpRequest<ApiStationDevice[]>('/api/auth/station-devices')
  }

  /** Marks the browser this runs in. */
  async markStationDevice(device: In<'StationDeviceCreate'>): Promise<ApiStationDevice> {
    return httpRequest<ApiStationDevice>('/api/auth/station-devices', {
      method: 'POST',
      body: JSON.stringify(device),
    })
  }

  async endStationDevice(deviceId: string): Promise<void> {
    return requestVoid(`/api/auth/station-devices/${deviceId}`, { method: 'DELETE' })
  }
}
