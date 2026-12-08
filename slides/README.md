Put your own slides here, one folder per slide:

    slides/
      case-042/        <- all DICOM files of one slide (pyramid levels, label, overview)
        *.dcm

`docker compose up` (or `docker compose run --rm seed`) uploads every folder to
s3://pathology/slides/<folder>/. Already uploaded folders are skipped.
