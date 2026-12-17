"""Extract native 10 m wind vectors from WindNinja's downloaded NOMADS archive."""
import datetime
import json
import math
import pathlib
import struct
import subprocess
import sys
import tempfile
import zipfile

from osgeo import gdal, osr

gdal.UseExceptions()


def speed_and_direction(u, v, grid_north=0):
    speed = math.hypot(u, v) / .44704
    bearing = math.degrees(math.atan2(-u, -v)) + grid_north
    return [round(speed, 2), round(bearing % 360, 1) % 360]


def bearing(origin, point):
    lon, lat = map(math.radians, origin[:2])
    next_lon, next_lat = map(math.radians, point[:2])
    delta = next_lon - lon
    return math.degrees(math.atan2(math.sin(delta) * math.cos(next_lat),
        math.cos(lat) * math.sin(next_lat) - math.sin(lat) * math.cos(next_lat) * math.cos(delta)))


def grid_relative(path):
    fields = subprocess.check_output([
        'grib_get', '-w', 'typeOfLevel=heightAboveGround,level=10,parameterCategory=2,parameterNumber=2/3',
        '-p', 'uvRelativeToGrid', str(path)
    ], text=True, timeout=20).split()
    if not fields or fields[0] not in ('0', '1') or any(flag != fields[0] for flag in fields):
        raise ValueError('Could not determine the 10 m GRIB wind direction convention.')
    return fields[0] == '1'


def values(band, width, height):
    raw = band.ReadRaster(0, 0, width, height, buf_type=gdal.GDT_Float64)
    return struct.unpack(f'={width * height}d', raw)


def extract(path, times):
    dataset = gdal.Open(str(path))
    winds = {}
    for index in range(1, dataset.RasterCount + 1):
        band = dataset.GetRasterBand(index)
        meta = band.GetMetadata()
        element = meta.get('GRIB_ELEMENT')
        if element not in ('UGRD', 'VGRD') or meta.get('GRIB_SHORT_NAME') != '10-HTGL':
            continue
        valid = int(meta['GRIB_VALID_TIME'].split()[0])
        if valid in times:
            winds.setdefault(valid, {})[element] = band
    if not winds:
        return {}

    relative = grid_relative(path)
    source = dataset.GetSpatialRef()
    source.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    geographic = osr.SpatialReference()
    geographic.ImportFromEPSG(4326)
    geographic.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    convert = osr.CoordinateTransformation(source, geographic)
    width, height = dataset.RasterXSize, dataset.RasterYSize
    geo = dataset.GetGeoTransform()
    native = [gdal.ApplyGeoTransform(geo, col + .5, row + .5)
              for row in range(height) for col in range(width)]
    positions = convert.TransformPoints(native)
    north = convert.TransformPoints([(x, y + 10) for x, y in native]) if relative else None
    spacing = math.hypot(geo[1], geo[4]) * source.GetLinearUnits() if source.IsProjected() else None
    output = {}
    for valid, components in winds.items():
        if not all(key in components for key in ('UGRD', 'VGRD')):
            continue
        u_band, v_band = components['UGRD'], components['VGRD']
        points = []
        u_missing, v_missing = u_band.GetNoDataValue(), v_band.GetNoDataValue()
        for index, (u, v) in enumerate(zip(values(u_band, width, height), values(v_band, width, height))):
            lon, lat, _ = positions[index]
            if not (math.isfinite(u) and math.isfinite(v) and -180 <= lon <= 180 and -85 <= lat <= 85):
                continue
            if u == u_missing or v == v_missing or abs(u) >= 1000 or abs(v) >= 1000:
                continue
            angle = bearing(positions[index], north[index]) if north else 0
            points.append([round(lon, 7), round(lat, 7), *speed_and_direction(u, v, angle)])
        if points:
            output[valid] = {'points': points, 'spacingMeters': spacing}
    return output


def read_forecast(directory, timestamps):
    times = [int(datetime.datetime.fromisoformat(stamp.replace('Z', '+00:00')).timestamp())
             for stamp in timestamps]
    result = {}
    with tempfile.TemporaryDirectory(dir=directory) as scratch:
        for archive in sorted(pathlib.Path(directory).rglob('*.zip')):
            with zipfile.ZipFile(archive) as source:
                for member in source.namelist():
                    if not member.lower().endswith(('.grb', '.grib', '.grb2', '.grib2')):
                        continue
                    path = pathlib.Path(scratch) / 'forecast.grib2'
                    path.write_bytes(source.read(member))
                    result.update(extract(path, set(times) - result.keys()))
                    if len(result) == len(times):
                        return [result.get(time) for time in times]
    return [result.get(time) for time in times]


if __name__ == '__main__':
    print(json.dumps(read_forecast(sys.argv[1], sys.argv[2:]), allow_nan=False))
