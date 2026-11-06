FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt requirements-lock.txt ./
RUN pip install --no-cache-dir -r requirements.txt -c requirements-lock.txt
COPY server.py .
COPY realtime_service.py .
COPY speech_service.py .
COPY task_service.py .
COPY shopping_service.py .
COPY shopping_web.py .
COPY aid_reply.py aid_dispatcher.py aid_dialogue.py .
COPY travel_rules.py .
COPY local_ocr.py .
COPY data ./data
COPY web ./web
ENV PORT=7860
ENV HOSTED_PREVIEW=1
EXPOSE 7860
CMD ["python", "server.py"]
