"""Photo-to-twin: metric, fixed-topology face models from multi-angle phone photographs.

The pipeline turns a guided phone capture into a *twin*: a face surface measured from the photos, on one shared
topology and UV layout, with appearance baked for physically based rendering and the evidence that says how far
to trust it. Design and results: ``design/photo_to_twin.md``.

Stages (each in its own module):

========== ==========================================================================================================
``qc``     Frame quality: sharpness, exposure and clipping, measured again on the server.
``calib``  The capture kit: the ChArUco scale card and the separate check bar, detected in every frame.
``sfm``    Camera poses and intrinsics by structure from motion (COLMAP through pycolmap), focal prior from the card.
``scale``  Metric scale and world frame from the card (Umeyama similarity), verified on the check bar.
``face``   Face landmarks (MediaPipe) triangulated with visibility; the canonical face mesh as template.
``topo``   The template made dense: Loop subdivision with UVs and regions carried over.
``raster`` A NumPy z-buffer: depth, triangle and barycentric maps, in image or UV space.
``fit``    Similarity and non-rigid fit of the template to landmarks and sparse points.
``refine`` Multi-view photometric refinement along normals: the precision step. Confidence and provenance.
``bake``   UV-space texture bake, gain compensation, delighting, normal/occlusion maps.
``qa``     Hold-out photos, the check bar, ground truth on the bench, repeatability, and the grade.
``export`` GLB (LODs, PBR, per-vertex confidence), PLY and the manifest.
========== ==========================================================================================================

Only ``manifest`` is imported by the API; it needs the standard library alone. The other stages need NumPy,
SciPy, OpenCV, pycolmap and MediaPipe (``deploy/requirements-twin.txt``) and run in the reconstruction worker.
"""
